/**
 * ADR 0416 — `directoryPeople@1`: a plugin turns mail addresses it already
 * holds (from a system it connects) into people of the kernel's directory
 * (ADR 0300), so it can address them (`operatorDirectSend@1`) or recognise the
 * sender of a turn.
 *
 * The service confirms addresses; it does not list or search the directory. It
 * reads the kernel's synced `directory_people` only and calls no outside
 * system. The kernel publishes it as a facade with exactly these members
 * (ADR 0408); declare it as `optional_requires` and ask for it with
 * `permissions.directory` in the manifest.
 *
 * A miss is a typed reason, never an empty answer: "nobody has this address"
 * and "the directory cannot say" are different facts for the caller's report.
 */

/** Service name of the directory facade (`directoryPeople@1`). */
export const DIRECTORY_PEOPLE_SERVICE_NAME = 'directoryPeople';

/** Most addresses one `resolveByEmail` call takes. More is `invalid_request`. */
export const DIRECTORY_RESOLVE_MAX_EMAILS = 200;

/** A person of the directory, as far as a plugin sees one. */
export interface DirectoryPersonRef {
  /** `directory_people.id`: what `operatorDirectSend@1` takes as recipient.
   *  Stable for the person while the instance keeps the row. */
  readonly personId: string;
  /** The directory's tenant (Entra: the tenant id). */
  readonly tenantId: string;
  /** The person's id in the source (Entra: the AAD object id). On Teams it is
   *  the sender's channel user id, so `callerUserRef.id` of a Teams turn can
   *  be compared with it. */
  readonly objectId: string;
  readonly displayName: string;
}

/** Which stored field an address matched. */
export type DirectoryMatchField =
  /** The person's mail address. */
  | 'mail'
  /** The user principal name: the fallback when no person has the address as
   *  mail (an account without a mailbox, or a sign-in name that differs). */
  | 'upn';

/** Why an address names no person the plugin may use. */
export type DirectoryUnresolvedReason =
  /** No active or deprovisioned person has the address as mail or UPN. */
  | 'not_found'
  /** More than one active person matches; the kernel does not pick. */
  | 'ambiguous'
  /** The only match is deprovisioned or disabled. */
  | 'inactive'
  /** Not a mail address. */
  | 'invalid_email';

export type DirectoryEmailResolution =
  | {
      readonly outcome: 'resolved';
      /** The address as the caller stated it. */
      readonly email: string;
      readonly person: DirectoryPersonRef;
      readonly matchedOn: DirectoryMatchField;
    }
  | {
      readonly outcome: 'unresolved';
      readonly email: string;
      readonly reason: DirectoryUnresolvedReason;
    };

/** Why the directory could not answer at all. Never means "no such person". */
export type DirectoryUnavailableCode =
  /** The plugin's manifest does not declare `permissions.directory`. */
  | 'not_declared'
  /** No directory on this instance (no database, or no directory source). */
  | 'no_directory'
  /** A source is registered but no sync has completed yet. */
  | 'never_synced'
  /** More than {@link DIRECTORY_RESOLVE_MAX_EMAILS} addresses, or no array. */
  | 'invalid_request'
  /** The read failed. */
  | 'failed';

export type DirectoryResolveResult =
  | {
      readonly outcome: 'answered';
      /** One entry per stated address, in the stated order. */
      readonly results: readonly DirectoryEmailResolution[];
      /** ISO-8601 instant of the last completed directory sync. A person
       *  added to the tenant after it is `not_found` until the next sync. */
      readonly syncedAt: string;
    }
  | {
      readonly outcome: 'unavailable';
      readonly code: DirectoryUnavailableCode;
      /** Operator-readable. */
      readonly message: string;
    };

export interface DirectoryPeopleService {
  /**
   * Resolve mail addresses to directory people. Matching is exact and
   * case-insensitive, on mail first and on the UPN only for an address no
   * person has as mail. Never throws for an outcome named in
   * {@link DirectoryResolveResult}.
   */
  resolveByEmail(emails: readonly string[]): Promise<DirectoryResolveResult>;
}
