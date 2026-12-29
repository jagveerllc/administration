using Administration.Domain;
using Administration.Infrastructure;

namespace Administration.Tests;

public class FormTests
{
    private static readonly Operation Form = new("create", "Create", "", true, [
        new("title", "Title", "text", true, 10), new("at", "Start", "datetime", true, 35)
    ]);

    [Fact]
    public void Only_reviewed_fields_are_accepted()
    {
        var values = new Dictionary<string, string> { ["title"] = "Spring", ["at"] = "2027-01-02T00:00:00.000Z" };
        Assert.True(Form.Accepts(values));
        Assert.False(Form.Accepts(null));
        Assert.False((Form with { Fields = null }).Accepts(values));
        Assert.False(Form.Accepts(new(values) { ["owner"] = "unexpected" }));
        Assert.False(Form.Accepts(new(values) { ["at"] = "tomorrow" }));
        Assert.False(Form.Accepts(new(values) { ["title"] = "Much too long for the form" }));
        Assert.False(Form.Accepts(new(values) { ["title"] = " " }));
    }
}
