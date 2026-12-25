using Protocol;
using Server.Clean.AccountAbuse;

namespace Server.Clean.Admission;

/// <summary>登录完成后的扩展及握手准备阶段。只有通过二次身份复核才能提交；提前释放即放弃。</summary>
public interface ILoginAdmission
{
    ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> EnforceAsync(Guid accountId, Guid playerId,
        AccountRiskSignals? signals, AccountRiskPolicy policy, CancellationToken cancellationToken, string? accountName);

    ValueTask<IAdmissionLease?> PrepareAsync(Guid accountId, Guid playerId, AccountRiskSignals signals,
        AccountRiskPolicy policy, CancellationToken cancellationToken, string? accountName);

    string? ResolveKey(HttpContext context, AccountRiskSignals signals, string? clientKey);
}

public interface IAdmissionLease : IDisposable
{
    ValueTask<IReadOnlyList<EvictedDeviceAccountDto>?> CompleteAsync(CancellationToken cancellationToken);
}

/// <summary>开源版不为登录增加约束，也不产生附加通知。</summary>
public sealed class OpenLoginAdmission : ILoginAdmission
{
    public ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> EnforceAsync(Guid accountId, Guid playerId,
        AccountRiskSignals? signals, AccountRiskPolicy policy, CancellationToken cancellationToken, string? accountName)
        => ValueTask.FromResult<IReadOnlyList<EvictedDeviceAccountDto>>([]);

    public ValueTask<IAdmissionLease?> PrepareAsync(Guid accountId, Guid playerId, AccountRiskSignals signals,
        AccountRiskPolicy policy, CancellationToken cancellationToken, string? accountName) => new((IAdmissionLease?)null);

    public string? ResolveKey(HttpContext context, AccountRiskSignals signals, string? clientKey) => null;
}
