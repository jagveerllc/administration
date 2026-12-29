import type { Case, CaseAction } from '../../../shared/case';

/** Where an action stands on the page of a case. */
export type Place = 'reply' | 'note' | 'decision' | 'item' | 'handling' | 'task';

interface PlacedAction extends CaseAction {
  place: Place;
}

const known: PlacedAction[] = [
  {
    id: 'reply',
    place: 'reply',
    name: $localize`Send reply`,
    label: $localize`Reply to the applicant`,
    hint: $localize`The applicant will see this message. Exclude private details about other people.`,
  },
  {
    id: 'note',
    place: 'note',
    name: $localize`Add private note`,
    label: $localize`Note for the review team`,
    hint: $localize`Nobody else sees it. Keep sensitive evidence out of notes.`,
  },
  {
    id: 'resolve',
    place: 'decision',
    name: $localize`Resolve case`,
    hint: $localize`Describe the resolution for the applicant. Omit private notes and protected evidence.`,
  },
  {
    id: 'uphold',
    place: 'decision',
    name: $localize`Uphold decision`,
    hint: $localize`Explain the independent review and why the original decision stands.`,
  },
  {
    id: 'overturn',
    place: 'decision',
    name: $localize`Overturn decision`,
    hint: $localize`Explain the independent review, revised decision and remedy.`,
  },
  {
    id: 'restore',
    place: 'decision',
    name: $localize`Restore access`,
    hint: $localize`Explain the outcome to the applicant. Omit private details. Check for other applicable restrictions first.`,
  },
  {
    id: 'dismiss',
    place: 'decision',
    name: $localize`Dismiss case`,
    hint: $localize`Give the applicant a reason for dismissal and explain any available remedies.`,
  },
  {
    id: 'restrict',
    place: 'decision',
    name: $localize`Restrict access`,
    hint: $localize`Explain why this item requires a restriction and cite the applicable rule.`,
    danger: true,
  },
  {
    id: 'link-item',
    place: 'item',
    name: $localize`Verify and link item`,
    hint: $localize`Check the product item against the original complaint. Explain your match. Linking alone leaves visibility unchanged.`,
  },
  {
    id: 'lift-restriction',
    place: 'item',
    name: $localize`Approve restoration`,
    hint: $localize`Review the proposal and confirm no blocking notice or order. Explain the remedy to the owner. Other restrictions remain in force.`,
  },
  {
    id: 'assign',
    place: 'handling',
    name: $localize`Assign to me`,
    hint: $localize`Explain why you are taking responsibility for this case. This also acknowledges an open alert about it.`,
  },
  {
    id: 'escalate',
    place: 'handling',
    name: $localize`Escalate`,
    hint: $localize`Describe the urgency and who needs to review this case.`,
  },
  {
    id: 'hold',
    place: 'handling',
    name: $localize`Place hold`,
    hint: $localize`Record the authority, scope and next review date for preservation.`,
  },
  {
    id: 'release',
    place: 'handling',
    name: $localize`Release hold`,
    hint: $localize`Confirm the authority to end preservation and explain your decision.`,
  },
  {
    id: 'verify',
    place: 'task',
    name: $localize`Record verification`,
    hint: $localize`Explain which checks you completed. Do not include identity documents or credentials.`,
  },
  {
    id: 'verify-erasure',
    place: 'task',
    name: $localize`Verify account deletion request`,
    hint: $localize`For signed-in applicants requesting deletion of their own account. Require proof from Accounts and all configured processors. This does not delete an account.`,
  },
];

/** The answer goes to the person whose content was reported. */
const toOwner = {
  label: $localize`Reply to the content owner`,
  hint: $localize`The content owner will see this reply. Never identify the reporter.`,
};

const STEP = /^(deadline|complete|check|confirm|failed)\/([a-z][a-z0-9-]{0,62})$/;

/**
 * What the reviewer may do now, as the server lists it, arranged by what it is for. An action this page doesn't know isn't
 * offered.
 */
export function placed(
  ids: readonly string[],
  audience?: Case['replyAudience']
): Record<Place, CaseAction[]> {
  // One form records any of the deadlines.
  const deadline = ids.find((id) => id.startsWith('deadline/'));
  const steps = ids
    .filter((id) => !id.startsWith('deadline/') || id === deadline)
    .map(step)
    .filter((action) => !!action);
  const all = [...known.filter(({ id }) => ids.includes(id)), ...steps].map((action) =>
    action.id === 'reply' && audience === 'owner' ? { ...action, ...toOwner } : action
  );
  const at = (place: Place) => all.filter((action) => action.place === place);
  return {
    reply: at('reply'),
    note: at('note'),
    decision: at('decision'),
    item: at('item'),
    handling: at('handling'),
    task: at('task'),
  };
}

/** A step of a longer request: a deadline, or what a service that keeps the person's data has to do. */
function step(id: string): PlacedAction | null {
  const [, kind, name] = STEP.exec(id) ?? [];
  switch (kind) {
    case 'deadline':
      return {
        id,
        place: 'task',
        name: $localize`Record deadline`,
        hint: $localize`Record the authority and expected action. For restoration enter the earliest approved time for independent review. No automatic restoration occurs.`,
      };
    case 'complete':
      return {
        id,
        place: 'task',
        name: $localize`Close ${name} task`,
        hint: $localize`Record the outcome and evidence reference. Closing a task leaves any restriction in place.`,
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
        name: $localize`Confirm ${name}`,
        hint: $localize`Record the receipt and outcome, or explain why this processor is outside scope. Preserve any hold. Do not include customer data.`,
      };
    case 'failed':
      return {
        id,
        place: 'task',
        name: $localize`Report failure at ${name}`,
        hint: $localize`Record the failure and next step. This alerts the duty reviewer and keeps the request open.`,
      };
    default:
      return null;
  }
}
