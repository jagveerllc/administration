namespace Administration.Domain;

// Specialists choose individual deadlines. Intake can also set a conservative backstop.
// These clocks run independently of triage and survive decisions, appeals and closure.
public static class CaseDuties
{
    private static readonly string[] Kinds = ["notice", "removal", "copies", "filing", "preservation", "rights", "restoration"];
    // Each intake interval is a distinct policy. Reserve 100001–187600 so earlier
    // receipts still use the original interval if the installation changes policy.
    private const int IntakePolicy = 100000;
    public const int MaxFollowUpHours = 87600;
    private static bool FromIntake(CaseClock clock) =>
        clock.PolicyVersion > IntakePolicy && clock.PolicyVersion <= IntakePolicy + MaxFollowUpHours;

    public static void ScheduleFollowUp(this SupportCase ticket, int hours)
    {
        if (!ticket.Clocks.Any(c => c.Category == "intimate-imagery")) return;
        var due = ticket.ReceivedAt.AddHours(hours);
        foreach (var category in new[] { "duty-removal", "duty-copies", "duty-notice" })
            ticket.Clocks.Add(new CaseClock { Category = category, DueAt = due, PolicyVersion = IntakePolicy + hours });
        ticket.RecomputeDeadline();
    }

    public static bool IsDuty(this CaseClock clock) => clock.Category.StartsWith("duty-", StringComparison.Ordinal);
    public static IEnumerable<CaseClock> Pending(this SupportCase ticket) =>
        ticket.Clocks.Where(c => c.IsDuty() && c.ClosedAt == null);
    public static bool Handles(string action) => action.StartsWith("deadline/", StringComparison.Ordinal)
        || action.StartsWith("complete/", StringComparison.Ordinal) || action is "lift-restriction" or "earlier-receipt";

    public static IEnumerable<string> Steps(SupportCase ticket, string subject, DateTime now, bool sole = false)
    {
        if (ticket.RedactedAt != null || !sole && (ticket.Owner == subject || ticket.Applicant == subject)) yield break;
        // After an independent appeal decision the original specialist can propose a
        // restoration. Only another eligible specialist may approve it.
        var ownAppeal = !sole && ticket.Appealed && ticket.DecidedBy == subject;
        if (!ownAppeal && ticket.Pending().Any(FromIntake))
            yield return "earlier-receipt";
        var restorable = ticket.Status == "closed" && ticket.Restriction == true && !ticket.Held;
        foreach (var kind in Kinds)
        {
            var pending = ticket.Pending().SingleOrDefault(k => k.Category == "duty-" + kind);
            var restores = kind == "restoration" && restorable;
            if (pending == null)
            {
                // One reviewer needs no proposal of their own. A date is only for a case that has to wait for one.
                if (restores && sole) yield return "lift-restriction";
                if (kind == "restoration" ? restores && (ticket.Special || !sole) : ticket.Special && !ownAppeal)
                    yield return "deadline/" + kind;
                continue;
            }
            if (ownAppeal) continue;
            yield return "complete/" + kind;
            if (!restores || now < pending.DueAt) continue;
            if (sole)
            {
                yield return "lift-restriction";
                continue;
            }
            if (ticket.DecidedBy == subject) continue;
            var proposal = ticket.History.Where(e => e.Staff && e.Action == "deadline/restoration")
                .OrderByDescending(e => e.Revision).FirstOrDefault();
            if (proposal != null && proposal.Subject != subject &&
                !ticket.History.Any(e => e.Revision > proposal.Revision && e.Action is "appeal" or "hold" or "release"))
                yield return "lift-restriction";
        }
    }

    public static void Apply(SupportCase ticket, CaseAction request, string subject, DateTime now, bool sole = false)
    {
        if (request.Revision != ticket.Revision) throw SupportCase.Stale();
        if (!Steps(ticket, subject, now, sole).Contains(request.Action)) throw Rejection.Unavailable();
        if (request.Action == "earlier-receipt")
        {
            // A late import can already be overdue. Preserve intake, triage and any alerts already sent.
            if (request.Deadline is not { } receipt || receipt.UtcDateTime >= ticket.ReceivedAt)
                throw Rejection.Invalid();
            var clocks = ticket.Pending().Where(FromIntake).ToArray();
            var target = receipt.UtcDateTime.AddHours(clocks.First().PolicyVersion - IntakePolicy);
            if (clocks.Any(c => c.DueAt <= target)) throw Rejection.Invalid();
            foreach (var clock in clocks) clock.DueAt = target;
        }
        else if (request.Action.StartsWith("deadline/", StringComparison.Ordinal))
        {
            if (request.Deadline is not { } due || due.UtcDateTime < ticket.ReceivedAt ||
                due.UtcDateTime > now.AddYears(10)) throw Rejection.Invalid();
            ticket.Clocks.Add(new CaseClock { Category = "duty-" + request.Action[9..], DueAt = due.UtcDateTime });
        }
        else
        {
            var lift = request.Action == "lift-restriction";
            var kind = lift ? "restoration" : request.Action[9..];
            var task = ticket.Pending().SingleOrDefault(c => c.Category == "duty-" + kind);
            if (kind == "removal" && (FromIntake(task!) || request.RemovalOutcome != null) &&
                request.RemovalOutcome is not ("serving-checked" or "not-applicable"))
                throw Rejection.Invalid();
            if (task != null) task.ClosedAt = now;
            if (lift) ticket.Restriction = false;
        }
        ticket.Revision++;
        ticket.RecomputeDeadline();
    }

    public static void RecomputeDeadline(this SupportCase ticket)
    {
        ticket.DueAt = ticket.Clocks.Where(k => k.ClosedAt == null).Min(k => (DateTime?)k.DueAt);
    }
}
