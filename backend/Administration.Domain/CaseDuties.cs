namespace Administration.Domain;

// A specialist chooses each externally determined deadline. These records run independently
// of the triage clock and survive a moderation decision, appeal or case closure.
public static class CaseDuties
{
    private static readonly string[] Kinds = ["notice", "removal", "copies", "filing", "preservation", "rights", "restoration"];
    public static bool IsDuty(this CaseClock clock) => clock.Category.StartsWith("duty-", StringComparison.Ordinal);
    public static IEnumerable<CaseClock> Pending(this SupportCase ticket) =>
        ticket.Clocks.Where(c => c.IsDuty() && c.ClosedAt == null);
    public static bool Handles(string action) => action.StartsWith("deadline/", StringComparison.Ordinal)
        || action.StartsWith("complete/", StringComparison.Ordinal) || action == "lift-restriction";

    public static IEnumerable<string> Steps(SupportCase ticket, string subject, DateTime now, bool sole = false)
    {
        if (ticket.RedactedAt != null || !sole && (ticket.Owner == subject || ticket.Applicant == subject)) yield break;
        // After an independent appeal decision the original specialist can propose a
        // restoration. Only another eligible specialist may approve it.
        var ownAppeal = !sole && ticket.Appealed && ticket.DecidedBy == subject;
        foreach (var kind in Kinds)
        {
            var pending = ticket.Pending().SingleOrDefault(k => k.Category == "duty-" + kind);
            if (pending == null)
            {
                if (kind == "restoration"
                    ? ticket.Status == "closed" && ticket.Restriction == true && !ticket.Held
                    : !ownAppeal)
                    yield return "deadline/" + kind;
                continue;
            }
            if (ownAppeal) continue;
            yield return "complete/" + kind;
            if (kind != "restoration" || ticket.Status != "closed" || ticket.Restriction != true ||
                now < pending.DueAt || !sole && ticket.DecidedBy == subject || ticket.Held) continue;
            var proposal = ticket.History.Where(e => e.Staff && e.Action == "deadline/restoration")
                .OrderByDescending(e => e.Revision).FirstOrDefault();
            if (proposal != null && (sole || proposal.Subject != subject) &&
                !ticket.History.Any(e => e.Revision > proposal.Revision && e.Action is "appeal" or "hold" or "release"))
                yield return "lift-restriction";
        }
    }

    public static void Apply(SupportCase ticket, CaseAction request, string subject, DateTime now, bool sole = false)
    {
        if (request.Revision != ticket.Revision) throw SupportCase.Stale();
        if (!Steps(ticket, subject, now, sole).Contains(request.Action)) throw Rejection.Unavailable();
        if (request.Action.StartsWith("deadline/", StringComparison.Ordinal))
        {
            if (request.Deadline is not { } due || due.UtcDateTime < ticket.ReceivedAt ||
                due.UtcDateTime > now.AddYears(10)) throw Rejection.Invalid();
            ticket.Clocks.Add(new CaseClock { Category = "duty-" + request.Action[9..], DueAt = due.UtcDateTime });
        }
        else
        {
            var lift = request.Action == "lift-restriction";
            var kind = lift ? "restoration" : request.Action[9..];
            ticket.Pending().Single(c => c.Category == "duty-" + kind).ClosedAt = now;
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
