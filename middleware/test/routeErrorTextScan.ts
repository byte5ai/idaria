/**
 * #2735 — finds the places where a route answers a 5xx with the text of an
 * error it caught. Syntactic, per file: it follows a caught error through
 * local variables, through `String(err)`, `err.message`, template strings and
 * helper calls such as `msg(err)`, and through functions of the same file that
 * put a parameter into the answer. It does not see a value that crosses files
 * (the failure object a service returns), an event written to an open stream,
 * or `writeHead`: those need a test of their own.
 */

import ts from 'typescript';

export interface ErrorTextSite {
  /** The named function or the route (`POST /x/:id`) around the answer. */
  readonly where: string;
  readonly line: number;
  readonly text: string;
}

/** Parameters that hold a caught error by convention. */
const ERROR_PARAM = /^(e|ex|err|error)$/;
/** Fields of an error that are stable by contract, not free text. */
const STABLE_FIELDS = new Set(['code', 'name', 'status', 'statusCode']);
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'use', 'all']);
/** Logs the error itself and answers a fixed text. */
const NEUTRAL_ANSWER = 'answerInternalError';
const RESPONSE = /^(res|response)$/;
const SENDS = new Set(['json', 'send', 'end']);
const MAX_DEPTH = 12;

type Declaration = ts.VariableDeclaration | ts.ParameterDeclaration;

export function findErrorTextAnswers(fileName: string, source: string): ErrorTextSite[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const calls: ts.CallExpression[] = [];
  const literals: ts.ObjectLiteralExpression[] = [];
  const assignments: ts.BinaryExpression[] = [];
  visit(file, (node) => {
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isObjectLiteralExpression(node)) literals.push(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) assignments.push(node);
  });

  /** Functions whose parameter at the index ends up in a 5xx answer. */
  const sinks = new Map<string, Set<number>>();
  /** Where a function of this file takes the status it answers with. */
  const statusIndex = new Map<string, number>();
  visit(file, (node) => {
    const name = ts.isFunctionLike(node) ? functionName(node) : undefined;
    if (!name || !ts.isFunctionLike(node)) return;
    const index = node.parameters.findIndex((param) => param.name.getText() === 'status');
    if (index !== -1) statusIndex.set(name, index);
  });

  const valuesOf = (decl: Declaration): ts.Expression[] => {
    const assigned = assignments
      .filter((a) => {
        // `body.message = …` fills `body` as well
        const target = rootOf(a.left);
        return target !== undefined && resolve(target) === decl;
      })
      .map((a) => a.right);
    return decl.initializer ? [decl.initializer, ...assigned] : assigned;
  };

  /** Does the value of `node` contain the text of a caught error? */
  const carries = (node: ts.Node, depth = 0): boolean => {
    if (depth > MAX_DEPTH || ts.isTypeNode(node) || ts.isFunctionLike(node)) return false;
    if (ts.isIdentifier(node)) {
      const decl = resolve(node);
      if (!decl || isStableBinding(decl.name, node.text)) return false;
      return isErrorValue(decl) || valuesOf(decl).some((value) => carries(value, depth + 1));
    }
    if (ts.isPropertyAccessExpression(node)) {
      return !STABLE_FIELDS.has(node.name.text) && carries(node.expression, depth);
    }
    // a comparison or a check answers a boolean, not the text
    if (ts.isBinaryExpression(node) && isCheck(node.operatorToken.kind)) return false;
    if (ts.isPrefixUnaryExpression(node) || ts.isTypeOfExpression(node)) return false;
    if (ts.isConditionalExpression(node)) return carries(node.whenTrue, depth) || carries(node.whenFalse, depth);
    if (ts.isPropertyAssignment(node)) return carries(node.initializer, depth);
    return ts.forEachChild(node, (child) => carries(child, depth) || undefined) ?? false;
  };

  /** Records the parameters `node` is built from, so that callers are checked too. */
  const noteSinks = (node: ts.Node, depth = 0): boolean => {
    if (depth > MAX_DEPTH || ts.isTypeNode(node) || ts.isFunctionLike(node)) return false;
    if (ts.isIdentifier(node)) {
      const decl = resolve(node);
      // an error parameter is reported where it is answered, once
      if (!decl || isErrorValue(decl)) return false;
      if (ts.isVariableDeclaration(decl)) {
        return valuesOf(decl).map((value) => noteSinks(value, depth + 1)).includes(true);
      }
      const name = functionName(decl.parent);
      if (!name) return false;
      const index = decl.parent.parameters.findIndex((param) => param === decl);
      const known = sinks.get(name) ?? new Set<number>();
      if (known.has(index)) return false;
      sinks.set(name, new Set([...known, index]));
      return true;
    }
    if (ts.isPropertyAccessExpression(node)) return noteSinks(node.expression, depth);
    if (ts.isPropertyAssignment(node)) return noteSinks(node.initializer, depth);
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => void children.push(child));
    return children.map((child) => noteSinks(child, depth)).includes(true);
  };

  const mayBe5xx = (status: ts.Expression, depth = 0): boolean => {
    if (ts.isNumericLiteral(status)) return Number(status.text) >= 500;
    if (ts.isConditionalExpression(status)) return mayBe5xx(status.whenTrue, depth) || mayBe5xx(status.whenFalse, depth);
    if (ts.isParenthesizedExpression(status) || ts.isAsExpression(status)) return mayBe5xx(status.expression, depth);
    if (ts.isIdentifier(status) && depth < MAX_DEPTH) {
      const decl = resolve(status);
      if (decl && ts.isVariableDeclaration(decl)) return valuesOf(decl).some((value) => mayBe5xx(value, depth + 1));
    }
    return true;
  };

  /** The arguments of `call` that reach the client in a 5xx answer. */
  const answered = (call: ts.CallExpression): readonly ts.Expression[] => {
    const callee = call.expression;
    // its third argument is the error, for the log only
    if (ts.isIdentifier(callee) && callee.text === NEUTRAL_ANSWER) return call.arguments.slice(1, 2);
    const status = statusInChain(callee) ?? statusSetBefore(call);
    if (status) return mayBe5xx(status) ? call.arguments : [];
    const getsResponse = call.arguments.some((arg) => ts.isIdentifier(arg) && RESPONSE.test(arg.text));
    if (getsResponse && call.arguments.some((arg) => ts.isNumericLiteral(arg) && is5xx(arg.text))) return call.arguments;
    const passed = ts.isIdentifier(callee) ? call.arguments[statusIndex.get(callee.text) ?? -1] : undefined;
    if (passed && !mayBe5xx(passed)) return [];
    const sink = ts.isIdentifier(callee) ? sinks.get(callee.text) : undefined;
    return sink ? call.arguments.filter((_, index) => sink.has(index)) : [];
  };

  let grew = true;
  while (grew) grew = calls.flatMap((call) => answered(call).map((part) => noteSinks(part))).includes(true);

  const answers = calls.filter((call) => answered(call).some((part) => carries(part)));
  // `{ status: 500, message: err.message }`, sent by the caller
  const results = literals.filter((literal) => literal.properties.some(isStatus5xx) && carries(literal));
  return [...answers, ...results].map((node) => toSite(file, node)).sort((a, b) => a.line - b.line);
}

function visit(node: ts.Node, fn: (node: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

function is5xx(text: string): boolean {
  return /^5\d\d$/.test(text);
}

function isStatus5xx(property: ts.ObjectLiteralElementLike): boolean {
  return (
    ts.isPropertyAssignment(property) &&
    /^(status|statusCode|httpStatus)$/.test(property.name.getText()) &&
    ts.isNumericLiteral(property.initializer) &&
    is5xx(property.initializer.text)
  );
}

function isCheck(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.InstanceOfKeyword ||
    kind === ts.SyntaxKind.InKeyword ||
    kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    kind === ts.SyntaxKind.EqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsToken
  );
}

/** A catch binding, the parameter of a `.catch(…)` handler, or a parameter named like an error. */
function isErrorValue(decl: Declaration): boolean {
  if (ts.isVariableDeclaration(decl)) return ts.isCatchClause(decl.parent);
  if (ts.isIdentifier(decl.name) && ERROR_PARAM.test(decl.name.text)) return true;
  const call = decl.parent.parent;
  return (
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === 'catch'
  );
}

/** `S` of `res.status(S).type(…).json`. */
function statusInChain(callee: ts.Expression): ts.Expression | undefined {
  let node: ts.Expression = callee;
  for (;;) {
    if (ts.isPropertyAccessExpression(node)) {
      node = node.expression;
    } else if (ts.isCallExpression(node)) {
      const inner = node.expression;
      if (ts.isPropertyAccessExpression(inner) && inner.name.text === 'status') return node.arguments[0];
      node = inner;
    } else {
      return undefined;
    }
  }
}

/** `body` of `body.details.message`, or the identifier itself. */
function rootOf(target: ts.Expression): ts.Identifier | undefined {
  let node = target;
  while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) node = node.expression;
  return ts.isIdentifier(node) ? node : undefined;
}

/** `S` of a `res.status(S);` or `res.statusCode = S;` earlier in the block of `res.json(…);`. */
function statusSetBefore(call: ts.CallExpression): ts.Expression | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !SENDS.has(callee.name.text)) return undefined;
  if (!ts.isIdentifier(callee.expression) || !RESPONSE.test(callee.expression.text)) return undefined;
  const statement = call.parent;
  if (!ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent)) return undefined;
  const before = statement.parent.statements.slice(0, statement.parent.statements.indexOf(statement)).reverse();
  for (const { expression } of before.filter(ts.isExpressionStatement)) {
    if (ts.isCallExpression(expression)) {
      const status = expression.expression.getText() === `${callee.expression.text}.status` ? expression.arguments[0] : undefined;
      if (status) return status;
    }
    if (ts.isBinaryExpression(expression) && expression.left.getText() === `${callee.expression.text}.statusCode`) return expression.right;
  }
  return undefined;
}

function functionName(fn: ts.SignatureDeclaration): string | undefined {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
  if (ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text;
  return undefined;
}

function declares(binding: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(binding)) return binding.text === name;
  return binding.elements.some((element) => ts.isBindingElement(element) && declares(element.name, name));
}

/** `code` of `const { status, code } = toHttp(err)`. */
function isStableBinding(binding: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(binding)) return false;
  return binding.elements.some(
    (element) =>
      ts.isBindingElement(element) &&
      ts.isIdentifier(element.name) &&
      element.name.text === name &&
      STABLE_FIELDS.has((element.propertyName ?? element.name).getText()),
  );
}

/** The variable, parameter or catch binding an identifier refers to. */
function resolve(id: ts.Identifier): Declaration | undefined {
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (ts.isCatchClause(scope) && scope.variableDeclaration && declares(scope.variableDeclaration.name, id.text)) {
      return scope.variableDeclaration;
    }
    if (ts.isFunctionLike(scope)) {
      for (const param of scope.parameters) {
        if (ts.isParameter(param) && declares(param.name, id.text)) return param;
      }
    }
    if (ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isCaseOrDefaultClause(scope)) {
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        const found = statement.declarationList.declarations.find((decl) => declares(decl.name, id.text));
        if (found) return found;
      }
    }
  }
  return undefined;
}

function toSite(file: ts.SourceFile, node: ts.Node): ErrorTextSite {
  return {
    where: whereOf(node),
    line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    text: node.getText().replace(/\s+/g, ' ').slice(0, 160),
  };
}

function whereOf(node: ts.Node): string {
  for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
    if (ts.isCallExpression(scope) && ts.isPropertyAccessExpression(scope.expression)) {
      const method = scope.expression.name.text;
      const route = scope.arguments[0];
      if (ROUTE_METHODS.has(method) && route && ts.isStringLiteral(route)) return `${method.toUpperCase()} ${route.text}`;
    }
    if (ts.isFunctionLike(scope)) {
      const name = functionName(scope);
      if (name) return name;
    }
  }
  return '(module)';
}
