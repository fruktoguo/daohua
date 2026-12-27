using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>宿主组件内的强类型同步工作槽；同槽重入时恢复之前借用的负载和结果。</summary>
internal struct TagCommand<TTag, TInput, TResult>
    where TTag : ISystemTag
    where TInput : struct
    where TResult : struct
{
    private TInput? _input;
    private TResult? _result;

    internal readonly TInput Input => _input ?? throw new InvalidOperationException("Tag 缺少当前派发上下文。");

    internal void Complete(TResult result)
    {
        if (!_input.HasValue || _result.HasValue)
        {
            // 即使内核捕获回调异常，也不能沿用第一次写入的结果继续执行。
            this = default;
            throw new InvalidOperationException($"Tag {typeof(TTag).Name} 未派发或重复提交结果。");
        }
        _result = result;
    }

    internal TResult DispatchExclusive(YuoComponent owner, TInput input, string scope)
    {
        if (_input.HasValue) throw new InvalidOperationException($"{scope} {typeof(TTag).Name} 不允许重入。");
        return Dispatch(owner, input, scope);
    }

    internal TResult Dispatch(YuoComponent owner, TInput input, string scope = "行动 Tag")
    {
        var parent = this;
        this = new() { _input = input };
        try
        {
            YuoWorld.RunSystem<TTag>(owner.Entity);
            return _result ?? throw new InvalidOperationException($"{scope} {typeof(TTag).Name} 未被消费。");
        }
        finally
        {
            this = parent;
        }
    }
}
