import type { CaseAction } from '../../../shared/case';
import type { StaffCase } from '../core/cases';

/** Where an action stands on the page of a case. */
export type Place = 'reply' | 'close' | 'note' | 'decision' | 'item' | 'task' | 'more';

interface PlacedAction extends CaseAction {
  place: Place;
}

const known: PlacedAction[] = [
  {
    id: 'reply',
    place: 'reply',
    name: $localize`Send`,
    label: $localize`Reply to the applicant`,
    hint: $localize`The applicant will see this message. Exclude private details about other people.`,
  },
  {
    id: 'resolve',
    place: 'close',
    name: $localize`Send and close`,
    hint: '',
  },
  {
    id: 'note',
    place: 'note',
    name: $localize`Add private note`,
    label: $localize`Note for the review team`,
    hint: $localize`Nobody else sees it. Keep sensitive evidence out of notes.`,
  },
  {
    id: 'uphold',
    place: 'decision',
    name: $localize`Keep the decision`,
    hint: $localize`Say what you looked at again and why the decision stands. The person who appealed gets this message.`,
  },
  {
    id: 'overturn',
    place: 'decision',
    name: $localize`Change the decision`,
    hint: $localize`Say what you looked at again and what changes now. The person who appealed gets this message.`,
  },
  {
    id: 'restore',
    place: 'decision',
    name: $localize`Leave it visible`,
    label: $localize`Message to whoever reported it`,
    hint: $localize`The item stays as it is. Exclude private details about other people.`,
    text: $localize`We looked at what you reported, and it can stay. Thank you for telling us.`,
  },
  {
    id: 'restrict',
    place: 'decision',
    name: $localize`Hide the item`,
    label: $localize`Message to the content owner`,
    hint: $localize`Say which rule the item breaks and why. Never identify the reporter.`,
    danger: true,
  },
  {
    id: 'dismiss',
    place: 'decision',
    name: $localize`Refuse the request`,
    hint: $localize`For somebody who can’t show who they are. Give the applicant the reason and explain any available remedies.`,
  },
  {
    id: 'lift-restriction',
    place: 'item',
    name: $localize`Show it again`,
    label: $localize`Message to the content owner`,
    hint: $localize`First make sure that no notice or order stands against it. The item stays hidden while another restriction remains.`,
  },
  {
    id: 'verify',
    place: 'task',
    name: $localize`Record verification`,
    hint: $localize`Describe the request and how you verified the applicant’s authority. Do not include identity documents or credentials.`,
  },
  {
    id: 'verify-erasure',
    place: 'task',
    name: $localize`Verify account deletion request`,
    hint: $localize`For signed-in applicants requesting deletion of their own account. Require proof from Accounts and all configured processors. This does not delete an account.`,
  },
  {
    id: 'earlier-receipt',
    place: 'task',
    name: $localize`Record earlier receipt`,
    label: $localize`Private reason and reference`,
    hint: $localize`Enter when the original email arrived, before this case was opened. Explain how you confirmed the time. Pending deadlines can only move earlier.`,
  },
  {
    id: 'assign',
    place: 'more',
    name: $localize`Assign to me`,
    hint: $localize`Explain why you are taking responsibility for this case.`,
  },
  {
    id: 'link-item',
    place: 'more',
    name: $localize`Verify and link item`,
    hint: $localize`Check the product item against the original complaint. Explain your match. Linking alone leaves visibility unchanged.`,
  },
  {
    id: 'hold',
    place: 'more',
    name: $localize`Place hold`,
    hint: $localize`Record the authority, scope and next review date. This hold preserves the Support case only. Arrange any necessary holds with other services separately.`,
  },
  {
    id: 'release',
    place: 'more',
    name: $localize`Release hold`,
    hint: $localize`Confirm the authority to end preservation and explain your decision.`,
  },
];

/** What some actions are called and say in this case. */
function wording(id: string, item: StaffCase): Partial<CaseAction> {
  // The answer goes to the person whose content was reported.
  if (id === 'reply' && item.replyAudience === 'owner')
    return {
      label: $localize`Reply to the content owner`,
      hint: $localize`The content owner will see this reply. Never identify the reporter.`,
    };
  if (id === 'reply' && item.reports)
    return {
      label: $localize`Reply to everyone who reported it`,
      hint: $localize`All of them will see this message. Exclude private details about other people.`,
    };
  if (id === 'restore' && item.itemDecision?.hidden) return { name: $localize`Show it again` };
  return {};
}

const STEP = /^(deadline|complete|check|confirm|failed)\/([a-z][a-z0-9-]{0,62})$/;

/**
 * What the reviewer may do now, as the server lists it, arranged by what it is for. An action this page doesn't know isn't
 * offered.
 */
export function placed(item: StaffCase | null): Record<Place, CaseAction[]> {
  const ids = item?.actions ?? [];
  // One form records any of the deadlines.
  const deadline = ids.find((id) => id.startsWith('deadline/'));
  const steps = ids
    .filter((id) => !id.startsWith('deadline/') || id === deadline)
    .map(step)
    .filter((action) => !!action);
  const all = [...known.filter(({ id }) => ids.includes(id)), ...steps].map((action) => ({
    ...action,
    ...(item && wording(action.id, item)),
  }));
  const at = (place: Place) => all.filter((action) => action.place === place);
  return {
    reply: at('reply'),
    close: at('close'),
    note: at('note'),
    decision: at('decision'),
    item: at('item'),
    task: at('task'),
    more: at('more'),
  };
}

/** A step of a longer request: a deadline, or what a service that keeps the person's data has to do. */
function step(id: string): PlacedAction | null {
  const [, kind, name] = STEP.exec(id) ?? [];
  switch (kind) {
    case 'deadline':
      return {
        id,
        place: 'more',
        name: $localize`Record deadline`,
        hint: $localize`Record the authority and expected action. For restoration enter the earliest approved time for independent review. No automatic restoration occurs.`,
      };
    case 'complete':
      if (name === 'removal')
        return {
          id,
          place: 'task',
          name: $localize`Close removal task`,
          label: $localize`Private findings or reason`,
          hint: $localize`Before verifying removal, check the player, direct links, files, caches and previews. Record what you checked and the results, or explain why removal does not apply. Leave this task open if access remains.`,
        };
      return {
        id,
        place: 'task',
        name: $localize`Close ${name} task`,
        hint: completionHint(name),
      };
    case 'check':
      return {
        id,
        place: 'task',
        name: $localize`Check ${name} receipt`,
        hint: $localize`Read the status from the registered service. Pending and failed steps stay open. Record why you are checking, without personal data.`,
      };
    case 'confirm':
      return {
        id,
        place: 'task',
        name: $localize`Confirm ${processorName(name)}`,
        label: $localize`Private outcome or reason for exclusion`,
        hint: processorHint(name),
      };
    case 'failed':
      return {
        id,
        place: 'task',
        name: $localize`Report failure at ${processorName(name)}`,
        hint: $localize`Record the failure and next step. This alerts the duty reviewer and keeps the request open.`,
      };
    default:
      return null;
  }
}

function completionHint(name: string): string {
  switch (name) {
    case 'notice':
      return $localize`Contact guests manually using the contact they supplied. Record how and when you notified the requester, or explain why notice does not apply. Closing this task sends no message.`;
    case 'copies':
      return $localize`Record where you looked for identical copies, what you found and what you removed, or explain why a search does not apply.`;
    default:
      return $localize`Record the outcome and evidence reference, or explain why the task does not apply. Closing a task leaves any restriction in place.`;
  }
}

function processorName(name: string): string {
  if (name === 'service-records') return $localize`service records`;
  if (name === 'external-copies') return $localize`external copies`;
  return name;
}

function processorHint(name: string): string {
  switch (name) {
    case 'service-records':
      return $localize`Identify affected accounts and products by opaque reference. Record the export, correction or other requested outcome, or explain exclusions. For deletion, check each product’s ErasedAt separately from identity cleanup. Omit personal data.`;
    case 'external-copies':
      return $localize`Check relevant processors, backups, holds and exceptions for the requested action. Record outcomes by opaque reference or explain exclusions. A Support hold does not pause deletion elsewhere. Omit personal data.`;
    default:
      return $localize`Record the receipt and outcome, or explain why this processor is outside scope. Preserve any hold. Do not include customer data.`;
  }
}
