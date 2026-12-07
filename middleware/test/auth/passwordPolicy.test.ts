import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  COMMON_PASSWORDS_FILE,
  commonPasswordsOf,
  loadCommonPasswords,
  NO_COMMON_PASSWORDS,
  parseCommonPasswords,
} from '../../src/auth/commonPasswords.js';
import {
  createPasswordPolicy,
  defaultPasswordPolicy,
  describePasswordPolicy,
  foldPassword,
  instanceHostOf,
  isRepeatedUnit,
  isRepetitive,
  MAX_PASSWORD_LENGTH,
  passwordLength,
  passwordLengthLimits,
  RELAXED_MIN_PASSWORD_LENGTH,
  relaxedPasswordPolicy,
  resolvePasswordPolicyMode,
  significantText,
  STRICT_MIN_PASSWORD_LENGTH,
} from '../../src/auth/passwordPolicy.js';
import { createBootPasswordPolicy } from '../../src/auth/passwordPolicyBoot.js';
import { MAX_LOGIN_PASSWORD_LENGTH } from '../../src/auth/providers/LocalPasswordProvider.js';

/** A strict policy over a list the test controls. */
function strict(entries: readonly string[] = [], instanceHost?: string) {
  return createPasswordPolicy({
    mode: 'strict',
    commonPasswords: commonPasswordsOf(entries.map(foldPassword)),
    instanceHost,
  });
}

/** 20 characters no list, pattern or context word touches. */
const GOOD = 'vexing-quartz-lumber';

describe('passwordPolicy: mode', () => {
  it('an explicit setting wins over NODE_ENV, in both directions', () => {
    assert.deepEqual(resolvePasswordPolicyMode({ configured: 'relaxed', nodeEnv: 'production' }), {
      mode: 'relaxed',
      source: 'setting',
    });
    assert.deepEqual(resolvePasswordPolicyMode({ configured: 'strict', nodeEnv: 'development' }), {
      mode: 'strict',
      source: 'setting',
    });
  });

  it('without a setting only NODE_ENV=development is relaxed', () => {
    const modeFor = (nodeEnv: string | undefined) =>
      resolvePasswordPolicyMode({ nodeEnv }).mode;
    assert.equal(modeFor('development'), 'relaxed');
    assert.equal(modeFor('production'), 'strict');
    // Unset, a typo and a test runner are not development stacks.
    assert.equal(modeFor(undefined), 'strict');
    assert.equal(modeFor(''), 'strict');
    assert.equal(modeFor('Development'), 'strict');
    assert.equal(modeFor('test'), 'strict');
    assert.equal(resolvePasswordPolicyMode({ nodeEnv: 'development' }).source, 'node_env');
  });

  it('a router without a wired policy gets the strict one', () => {
    const policy = defaultPasswordPolicy();
    assert.equal(policy.mode, 'strict');
    assert.equal(policy.minLength, STRICT_MIN_PASSWORD_LENGTH);
  });
});

describe('passwordPolicy: lengths', () => {
  it('sign-in and every setter share one maximum', () => {
    assert.equal(MAX_PASSWORD_LENGTH, 1024);
    assert.equal(MAX_LOGIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH);
    assert.equal(RELAXED_MIN_PASSWORD_LENGTH, 8);
    assert.equal(STRICT_MIN_PASSWORD_LENGTH, 15);
  });

  it('relaxed accepts 8 to 1024 and names what is wrong otherwise', () => {
    const policy = relaxedPasswordPolicy();
    assert.equal(policy.check('p'.repeat(7)), 'too_short');
    assert.equal(policy.check('pqrstuvw'), null);
    assert.equal(policy.check('p'.repeat(1024)), null);
    assert.equal(policy.check('p'.repeat(1025)), 'too_long');
  });

  it('relaxed applies the lengths only', () => {
    const policy = relaxedPasswordPolicy();
    // Common, repeating and made of the account's own words: all accepted.
    assert.equal(policy.check('password', { email: 'password@example.com' }), null);
    assert.equal(policy.check('aaaaaaaa'), null);
  });

  it('strict needs 15 characters', () => {
    const policy = strict();
    assert.equal(policy.check(GOOD.slice(0, 14)), 'too_short');
    assert.equal(policy.check(GOOD.slice(0, 15)), null);
  });

  it('the minimum counts code points after NFC, not UTF-16 units', () => {
    // 'e' + combining acute is one character after NFC.
    assert.equal(passwordLength('é'), 1);
    // One astral character is two UTF-16 units and one code point.
    assert.equal(passwordLength('\u{1F511}'), 1);
    const policy = relaxedPasswordPolicy();
    assert.equal(policy.check('\u{1F511}'.repeat(4)), 'too_short');
    assert.equal(policy.check('\u{1F511}\u{1F512}\u{1F513}\u{1F514}\u{1F515}\u{1F516}\u{1F517}\u{1F518}'), null);
    assert.equal(strict().check(`${'é'.repeat(7)}-quartz`), 'too_short');
  });

  it('normalising never makes a password count as longer than typed', () => {
    // U+0958 is excluded from composition: NFC turns it into two code points.
    const qa = 'क़';
    assert.equal([...qa.normalize('NFC')].length, 2);
    assert.equal(passwordLength(qa), 1);
    assert.equal(strict().check(qa.repeat(8)), 'too_short');
    // 14 of them plus a word of the account: the word still adds nothing.
    assert.equal(
      strict().check(`${qa}ख़ग़ज़ड़ढ़फ़क़ख़ग़ज़ड़-lovelace`, {
        email: 'lovelace@example.org',
      }),
      'contains_identifier',
    );
  });

  it('the maximum counts UTF-16 units, as sign-in does', () => {
    const policy = relaxedPasswordPolicy();
    const astral = Array.from({ length: 512 }, (_, i) => String.fromCodePoint(0x1f300 + i)).join('');
    assert.equal(astral.length, 1024);
    assert.equal(policy.check(astral), null);
    // 513 code points, 1025 units: within the minimum's unit, over sign-in's.
    assert.equal(policy.check(`${astral}p`), 'too_long');
    assert.equal(strict().check(`${astral}p`), 'too_long');
  });

  it('too_long is decided before anything reads the password', () => {
    let asked = false;
    const policy = createPasswordPolicy({
      mode: 'strict',
      commonPasswords: {
        floor: 0,
        size: 0,
        has: () => {
          asked = true;
          return false;
        },
      },
    });
    assert.equal(policy.check('p'.repeat(1025)), 'too_long');
    assert.equal(asked, false);
  });
});

describe('passwordPolicy: common passwords', () => {
  it('refuses a listed password whatever its case', () => {
    const policy = strict(['correcthorsebatterystaple']);
    assert.equal(policy.check('correcthorsebatterystaple'), 'common');
    assert.equal(policy.check('CorrectHorseBatteryStaple'), 'common');
    assert.equal(policy.check('correcthorsebatterystaple!'), null);
  });

  it('compares the whole password, never a part of it', () => {
    const policy = strict(['correcthorsebattery']);
    assert.equal(policy.check('my-correcthorsebattery-2'), null);
  });

  it('compares in the same normal form the length is counted in', () => {
    const policy = strict(['café-au-lait-ole-ole']);
    // Decomposed input, composed list entry.
    assert.equal(policy.check('café-au-lait-ole-ole'), 'common');
  });

  it('refuses one unit written again and again', () => {
    const policy = strict();
    assert.equal(policy.check('a'.repeat(15)), 'common');
    assert.equal(policy.check('abcabcabcabcabc'), 'common');
    assert.equal(policy.check('Tr0ub4dorTr0ub4dor'), 'common');
    assert.equal(policy.check('Tr0ub4dortr0ub4dor'), 'common');
    assert.equal(isRepeatedUnit('abab'), true);
    assert.equal(isRepeatedUnit('abca'), false);
    assert.equal(isRepeatedUnit('a'), false);
  });

  it('one or two characters before or after a repetition do not rescue it', () => {
    const policy = strict();
    assert.equal(policy.check('aaaaaaaaaaaaaab'), 'common');
    assert.equal(policy.check('passwordpassword1'), 'common');
    assert.equal(policy.check('passwordpassword1!'), 'common');
    assert.equal(policy.check('1passwordpassword'), 'common');
    assert.equal(policy.check('!1passwordpassword'), 'common');
    assert.equal(isRepetitive('abcabcabcabcabcd'), true);
    // Three characters are a part of the password, not an affix.
    assert.equal(policy.check('abcabcabcabcabcxyz'), null);
    assert.equal(isRepetitive(GOOD), false);
  });

  it('padding nobody has to guess adds no length', () => {
    const policy = strict();
    // White space at the ends and in runs.
    assert.equal(policy.check('password       '), 'too_short');
    assert.equal(policy.check('       password'), 'too_short');
    assert.equal(policy.check(`${' '.repeat(14)}a`), 'too_short');
    assert.equal(policy.check('pass          word'), 'too_short');
    // Zero-width characters and variation selectors.
    assert.equal(policy.check(`pass${'​'.repeat(11)}`), 'too_short');
    assert.equal(policy.check(`pw${'️'.repeat(13)}`), 'too_short');
    // Lone surrogates: the hash cannot tell one from another.
    assert.equal(policy.check('\ud800'.repeat(15)), 'too_short');
    assert.equal(passwordLength('𐀀'), 1, 'a proper pair is one character');
    assert.equal(significantText('  a ​  b\ud800  '), 'a b');
    // The relaxed mode counts the same way.
    assert.equal(relaxedPasswordPolicy().check('pw      '), 'too_short');
  });

  it('a passphrase keeps its spaces, and padding does not hide a listed password', () => {
    const policy = strict(['correct horse battery']);
    assert.equal(passwordLength('vexing quartz lumber'), 20);
    assert.equal(policy.check('vexing quartz lumber'), null);
    assert.equal(policy.check('  correct  horse   battery '), 'common');
    assert.equal(policy.check('correct​ horse battery'), 'common');
  });

  it('case folding lets ß and SS meet', () => {
    const policy = strict(['straßenbahnhaltestelle']);
    assert.equal(policy.check('STRASSENBAHNHALTESTELLE'), 'common');
    assert.equal(foldPassword('Straße'), foldPassword('STRASSE'));
  });

  it('has no composition rules', () => {
    const policy = strict();
    assert.equal(policy.check('vexingquartzlumber'), null);
    assert.equal(policy.check('vexing quartz lumber'), null);
    assert.equal(policy.check('918273645546372819'), null);
  });

  it('strict cannot be built without a list or with one that starts above the minimum', () => {
    assert.throws(() => createPasswordPolicy({ mode: 'strict' }), /common-password list/);
    assert.throws(
      () =>
        createPasswordPolicy({
          mode: 'strict',
          commonPasswords: { ...NO_COMMON_PASSWORDS, floor: STRICT_MIN_PASSWORD_LENGTH + 1 },
        }),
      /above the minimum/,
    );
  });
});

describe('passwordPolicy: the shipped list', () => {
  const list = loadCommonPasswords();

  it('loads, covers the strict minimum and holds no password text', () => {
    assert.ok(list.size > 1000, `only ${String(list.size)} entries`);
    assert.ok(list.floor <= STRICT_MIN_PASSWORD_LENGTH);
  });

  it('knows entries of the source and not their neighbours', () => {
    // Both are in the NCSC / Have I Been Pwned top 100,000.
    assert.equal(list.has(foldPassword('1q2w3e4r5t6y7u8i9o0p')), true);
    assert.equal(list.has(foldPassword('Password123456789')), true);
    assert.equal(list.has(foldPassword('1q2w3e4r5t6y7u8i9o0p!')), false);
    assert.equal(list.has(foldPassword(GOOD)), false);
  });

  it('the strict default refuses a listed password', () => {
    assert.equal(defaultPasswordPolicy().check('1q2w3e4r5t6y7u8i9o0p'), 'common');
    assert.equal(defaultPasswordPolicy().check(GOOD), null);
  });

  it('a file that is not what the header says is refused', () => {
    const head = '# format: sha256-64\n# floor: 12\n';
    assert.equal(parseCommonPasswords(`${head}# entries: 1\n0054a7de9d4fddcd\n`).size, 1);
    assert.equal(parseCommonPasswords(`${head}# entries: 0\n`).size, 0);
    assert.throws(() => parseCommonPasswords(`${head}# entries: 2\n0054a7de9d4fddcd\n`), /entries/);
    assert.throws(() => parseCommonPasswords(`${head}# entries: 1\nhunter2hunter2\n`), /hex digest/);
    assert.throws(() => parseCommonPasswords('# floor: 12\n# entries: 0\n'), /format/);
    assert.throws(() => parseCommonPasswords('# format: sha256-64\n# entries: 0\n'), /floor/);
    // A second "entries" line must not overrule the first.
    assert.throws(() => parseCommonPasswords(`${head}# entries: 5\n# entries: 0\n`), /twice/);
    assert.throws(() => loadCommonPasswords('/nonexistent/common-passwords.txt'), /not readable/);
  });

  it('is the file the build script wrote', () => {
    // The digests cannot be read in a review. A change to the file changes
    // this checksum, and whoever changes it says so here:
    // `node scripts/build-common-passwords.mjs`, then `shasum -a 256` the file.
    const sha256 = createHash('sha256').update(readFileSync(COMMON_PASSWORDS_FILE)).digest('hex');
    assert.equal(sha256, 'e6ecb0539d5f3a124ac3650ffbf0736203f3750c3353c86cd9f56dc6c936cf47');
    assert.equal(list.size, 1197);
    assert.equal(list.floor, 12);
  });
});

describe('passwordPolicy: context words', () => {
  it('the account and the product add no length', () => {
    const policy = strict();
    const subject = { email: 'Ada.Lovelace@example.org', displayName: 'Ada Lovelace' };
    // 17 characters, 11 without the product name.
    assert.equal(policy.check('idaria-admin-2026', subject), 'contains_identifier');
    // The address itself, and the address with a suffix.
    assert.equal(policy.check('ada.lovelace@example.org', subject), 'contains_identifier');
    assert.equal(policy.check('ada.lovelace@example.org1', subject), 'contains_identifier');
    // Parts of the local part, the display name and the mail domain.
    assert.equal(policy.check('lovelace-is-lovelace', subject), 'contains_identifier');
    assert.equal(policy.check('LOVELACE+example+77', subject), 'contains_identifier');
  });

  it('a password that is long enough without those words is fine', () => {
    const policy = strict();
    const subject = { email: 'ada.lovelace@example.org', displayName: 'Ada Lovelace' };
    assert.equal(policy.check(`idaria ${GOOD}`, subject), null);
    assert.equal(policy.check(`${GOOD} lovelace`, subject), null);
    assert.equal(policy.check(GOOD, subject), null);
  });

  it('the instance host counts as a context word, its top-level domain does not', () => {
    const policy = strict([], 'assistant.northwind.example');
    assert.equal(policy.check('northwind-rocks-2026'), 'contains_identifier');
    assert.equal(policy.check('assistant-is-here-42'), 'contains_identifier');
    // "example" is the last label here and stays a free word.
    assert.equal(policy.check('example-vexing-quartz'), null);
    assert.equal(instanceHostOf('https://assistant.northwind.example:8443/x'), 'assistant.northwind.example');
    assert.equal(instanceHostOf('not a url'), undefined);
    assert.equal(instanceHostOf(undefined), undefined);
  });

  it('ignores words shorter than four characters', () => {
    const policy = strict();
    // A two-letter local part would match half the dictionary.
    assert.equal(policy.check('alphabetical-al', { email: 'al@example.org' }), null);
    // "lee" is in "leeway"; a three-letter name part must not take it out.
    assert.equal(
      policy.check('planning leeway 99', { email: 'ann@example.org', displayName: 'Ann Lee' }),
      null,
    );
  });

  it('knows a name however it was typed', () => {
    const policy = strict();
    // Decomposed in the account, composed in the password.
    assert.equal(
      policy.check('joséfa-joséfa-123', { displayName: 'Joséfa' }),
      'contains_identifier',
    );
    // A script that writes vowels as marks: the name is one word.
    assert.equal(
      policy.check('सुनीता-सुनीता-123', { displayName: 'सुनीता' }),
      'contains_identifier',
    );
    // ß in the account, SS in the password.
    assert.equal(
      policy.check('STRASSER-und-STRASSER', { displayName: 'Straßer' }),
      'contains_identifier',
    );
  });

  it('removing one word must not reveal another', () => {
    const policy = strict();
    // "idaidariaria" becomes "idaria" once the inner word is gone.
    assert.equal(policy.check('idaidariaria-quartz-9'), 'contains_identifier');
  });

  it('a long display name is bounded work', () => {
    const policy = strict();
    const displayName = Array.from({ length: 50_000 }, (_, i) => `word${String(i)}`).join(' ');
    const started = Date.now();
    assert.equal(policy.check(GOOD, { email: 'ada@example.org', displayName }), null);
    assert.ok(Date.now() - started < 500);
  });
});

describe('passwordPolicy: what is published', () => {
  it('operators read the mode, a stranger only the two lengths', () => {
    const policy = createPasswordPolicy({ mode: 'relaxed', modeSource: 'node_env' });
    assert.deepEqual(describePasswordPolicy(policy), {
      mode: 'relaxed',
      mode_source: 'node_env',
      min_length: 8,
      max_length: 1024,
      common_passwords: 0,
    });
    assert.deepEqual(passwordLengthLimits(policy), { min_length: 8, max_length: 1024 });
    // Strict says how long its list is: "strict" over an empty list is less.
    assert.equal(describePasswordPolicy(strict(['correcthorsebatterystaple'])).common_passwords, 1);
  });
});

describe('passwordPolicy: boot', () => {
  function boot(input: { configured?: 'strict' | 'relaxed'; nodeEnv?: string }) {
    const logs: string[] = [];
    const warnings: string[] = [];
    const policy = createBootPasswordPolicy({
      ...input,
      publicBaseUrl: 'https://assistant.northwind.example',
      log: (m) => logs.push(m),
      warn: (m) => warnings.push(m),
    });
    return { policy, logs, warnings };
  }

  it('production is strict, says so once and warns about nothing', () => {
    const { policy, logs, warnings } = boot({ nodeEnv: 'production' });
    assert.equal(policy.mode, 'strict');
    assert.equal(policy.modeSource, 'node_env');
    assert.equal(warnings.length, 0);
    assert.match(logs.join('\n'), /password policy: strict/);
    // The instance host reached the policy.
    assert.equal(policy.check('northwind-rocks-2026'), 'contains_identifier');
  });

  it('development is relaxed and warns on every boot', () => {
    const { policy, warnings } = boot({ nodeEnv: 'development' });
    assert.equal(policy.mode, 'relaxed');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /RELAXED/);
    assert.match(warnings[0] ?? '', /AUTH_PASSWORD_POLICY=strict/);
  });

  it('relaxed under production is allowed, and warned about', () => {
    const { policy, warnings } = boot({ configured: 'relaxed', nodeEnv: 'production' });
    assert.equal(policy.mode, 'relaxed');
    assert.equal(policy.modeSource, 'setting');
    assert.equal(warnings.length, 1);
  });

  it('strict over an empty list boots, and says what is missing', () => {
    const warnings: string[] = [];
    const policy = createBootPasswordPolicy({
      nodeEnv: 'production',
      log: () => undefined,
      warn: (m) => warnings.push(m),
      loadList: () => parseCommonPasswords('# format: sha256-64\n# floor: 12\n# entries: 0\n'),
    });
    assert.equal(policy.mode, 'strict');
    assert.equal(policy.commonPasswordCount, 0);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /common-password list is empty/);
  });

  it('strict stops the boot when the list cannot be loaded', () => {
    assert.throws(
      () =>
        createBootPasswordPolicy({
          nodeEnv: 'production',
          log: () => undefined,
          warn: () => undefined,
          loadList: () => loadCommonPasswords('/nonexistent/common-passwords.txt'),
        }),
      /not readable/,
    );
  });
});
