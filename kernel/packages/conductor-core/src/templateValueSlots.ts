// Template value slots (ADR 0416): the settings of a workflow template that are
// neither a reference to an install-local entity (`slot:<kind>:<key>`, ADR 0132)
// nor prose (`slot:text:<key>`): a duration, a schedule with its time zone, a
// number, one of a few named options, a person of the directory.
//
// This module is the declaration and mapping contract only. The substitution
// walk, the integrity gate (`checkTemplateManifest`) and the `values` member of
// `TemplateSlots` / `TemplateSlotMapping` follow with the implementation; until
// then `checkTemplateManifest` refuses `slots.values` and every `slot:value:`
// token (`template_value_slots_unsupported`, #2892).

import type { LocalizedText } from './types.js';

/** Placeholder prefix of a value slot. A field holds the token and nothing
 *  else: `slot:value:<key>`, key grammar `[A-Za-z0-9_-]+`. */
export const VALUE_SLOT_PREFIX = 'slot:value:';

/** What a value slot holds. */
export type TemplateValueSlotType = 'duration' | 'schedule' | 'number' | 'choice' | 'person';

/** The designated fields a value slot of each type may stand in. A token in
 *  any other field is a manifest error. */
export const VALUE_SLOT_FIELDS: Readonly<Record<TemplateValueSlotType, readonly string[]>> = {
  duration: ['step.timer.duration', 'step.human.reminderInterval', 'step.human.deadline', 'step.input'],
  schedule: ['trigger.cron'],
  number: ['step.input'],
  choice: ['step.input'],
  person: ['step.input'],
};

interface TemplateValueSlotBase {
  /** unique among the value slots of a manifest. */
  key: string;
  /** human-readable, shown in the mapping form. */
  label: LocalizedText;
  /** authored help text for the mapping form. */
  description?: LocalizedText;
}

/** An ISO-8601 duration (`PT48H`, `P7D`); substituted as that string. */
export interface TemplateDurationSlot extends TemplateValueSlotBase {
  type: 'duration';
  default?: string;
  /** Shortest and longest accepted value, ISO-8601 durations. */
  min?: string;
  max?: string;
}

/** A cron schedule and the zone it is read in (ADR 0250). Stands in
 *  `trigger.cron`; instantiation writes `cron` and `timezone` of that trigger. */
export interface TemplateScheduleSlot extends TemplateValueSlotBase {
  type: 'schedule';
  /** A default never names a zone the instance did not choose: `timezone`
   *  absent = the form starts with the instance's zone. */
  default?: { cron: string; timezone?: string };
}

/** A JSON number; substituted as a number, not as text. */
export interface TemplateNumberSlot extends TemplateValueSlotBase {
  type: 'number';
  default?: number;
  min?: number;
  max?: number;
  /** `true` = whole numbers only. */
  integer?: boolean;
}

/** One of the options the template names (for example a report mode and a
 *  live mode); substituted as the option's `value`. */
export interface TemplateChoiceSlot extends TemplateValueSlotBase {
  type: 'choice';
  /** 2..12 options with unique values. */
  options: readonly { value: string; label: LocalizedText; description?: LocalizedText }[];
  /** The `value` of one option. */
  default?: string;
}

/**
 * A person of the directory (ADR 0300), or several. Substituted as
 * `directory:<directory_people.id>`, or as an array of such strings when
 * `multiple` is set. Never has a default and is never filled by the builder
 * chat: who is written to is the instantiating administrator's choice (ADR 0252).
 */
export interface TemplatePersonSlot extends TemplateValueSlotBase {
  type: 'person';
  /** `true` = a list of people (a pilot group). */
  multiple?: boolean;
  /** `true` = the administrator may leave it empty; an empty single slot is
   *  substituted as `null`, an empty list as `[]`. */
  optional?: boolean;
}

export type TemplateValueSlot =
  | TemplateDurationSlot
  | TemplateScheduleSlot
  | TemplateNumberSlot
  | TemplateChoiceSlot
  | TemplatePersonSlot;

/** A schedule as the administrator mapped it. */
export interface TemplateScheduleValue {
  cron: string;
  /** IANA zone, required at instantiation. */
  timezone: string;
}

/** Prefix of a directory person in a substituted value. */
export const DIRECTORY_PERSON_PREFIX = 'directory:';

/** What a mapping gives one value slot, by the slot's type: an ISO-8601
 *  duration, a schedule, a number, an option's value, one `directory:<id>` or a
 *  list of them. */
export type TemplateSlotValue = string | number | TemplateScheduleValue | readonly string[] | null;

/** value-slot key → mapped value: the future `values` member of
 *  `TemplateSlotMapping`. */
export type TemplateValueSlotMapping = Record<string, TemplateSlotValue>;

/** Why a mapped value is not accepted for its slot. */
export type TemplateValueSlotProblem =
  | 'missing'
  | 'wrong_type'
  | 'invalid_duration'
  | 'out_of_range'
  | 'not_an_integer'
  | 'invalid_cron'
  | 'invalid_timezone'
  | 'unknown_option'
  | 'unknown_person'
  | 'inactive_person';
