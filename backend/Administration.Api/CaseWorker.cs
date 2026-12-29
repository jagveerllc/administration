using Administration.Infrastructure;

internal sealed class CaseWorker(CaseMaintenance maintenance, ILogger<CaseWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try { await maintenance.Process(stoppingToken); }
            catch (Exception e) when (!stoppingToken.IsCancellationRequested)
            {
                // Do not put provider exceptions or applicant content in the application log.
                logger.LogError("Case maintenance failed ({Failure}). Check the support queue.", e.GetType().Name);
            }
        }
    }
}
