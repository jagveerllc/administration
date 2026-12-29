using Administration.Infrastructure;

internal sealed class ReceiptWorker(ReceiptReconciliation reconciler, ILogger<ReceiptWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(5));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try { await reconciler.Run(stoppingToken); }
            catch (Exception e) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError("Receipt reconciliation failed ({Failure}). Check support.", e.GetType().Name);
            }
        }
    }
}
