using System.Buffers;
using System.Buffers.Binary;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Protocol;

/// <summary>网络传输协议基础常量约束</summary>
public static class ProtocolConstants
{
    /// <summary>当前网络信封协议主版本号</summary>
    public const ushort CurrentVersion = 1;
    /// <summary>单帧网络包体最大允许字节数（1MB），超出将拒绝传输以防内存溢出</summary>
    public const int MaxFrameBytes = 1_048_576;
}

/// <summary>
/// 底层通信信封消息类型枚举。
/// 任何在此处增改的枚举，必须在同一次提交中同步对齐 frontend/src/network/protocol.ts。
/// </summary>
public enum WireMessageType : byte
{
    /// <summary>客户端发起的初次握手问候</summary>
    Hello = 1,
    /// <summary>服务端握手确认与指纹校验结果</summary>
    HelloAck = 2,
    /// <summary>全量角色状态快照下发</summary>
    Snapshot = 3,
    /// <summary>增量分段/资产变更快照下发</summary>
    SnapshotDelta = 4,
    /// <summary>行动排队意图请求（旧协议，推荐走 Command）</summary>
    ActionIntent = 5,
    /// <summary>行动排队响应</summary>
    ActionResult = 6,
    /// <summary>玩家资产钱包视图同步</summary>
    AssetView = 7,
    /// <summary>坊市盘口深度下发</summary>
    MarketBook = 8,
    /// <summary>坊市挂单操作请求</summary>
    MarketOrder = 9,
    /// <summary>通用协议级错误包</summary>
    Error = 10,
    /// <summary>心跳探活 Ping</summary>
    Ping = 11,
    /// <summary>心跳应答 Pong</summary>
    Pong = 12,
    /// <summary>调度冷挂机计算节点补算请求</summary>
    ComputeAdvanceRequest = 13,
    /// <summary>计算节点离线补算应答</summary>
    ComputeAdvanceResponse = 14,
    /// <summary>通用玩家命令（具体业务由内部 command 字段分发）</summary>
    Command = 15,
    /// <summary>通用玩家命令执行回执</summary>
    CommandResult = 16,
    /// <summary>服务端推送的战报/系统日志事件批次（仅 WebSocket 下行）</summary>
    LogBatch = 17,
    /// <summary>客户端发起传音频道发言（仅 WebSocket 上行）</summary>
    ChatSend = 18,
    /// <summary>服务端广播的单条传音消息（仅 WebSocket 下行）</summary>
    ChatMessage = 19,
    /// <summary>服务端回放某频道作用域最近 100 条传音（仅 WebSocket 下行）</summary>
    ChatHistory = 20,
    /// <summary>客户端发起社交指令（好友申请/队伍邀请等，仅 WebSocket 上行）</summary>
    SocialAction = 21,
    /// <summary>服务端下发社交状态（好友/申请/队伍/附近修士，仅 WebSocket 下行）</summary>
    SocialState = 22,
    /// <summary>客户端请求某频道作用域的历史回放（仅 WebSocket 上行）</summary>
    ChatHistoryRequest = 23,
    /// <summary>客户端登记/清除单位详情观察目标（仅 WebSocket 上行，火忘帧：非自身单位属性面板随快照按需投影）</summary>
    UnitInspect = 24,
    /// <summary>客户端请求组队大厅筛选结果（仅 WebSocket 上行）</summary>
    PartyLobbyRequest = 25,
    /// <summary>服务端下发组队大厅：公开队伍与匹配中散人列表（仅 WebSocket 下行）</summary>
    PartyLobby = 26,
    /// <summary>客户端请求队伍成员角色信息卡（仅 WebSocket 上行）</summary>
    PlayerCardRequest = 27,
    /// <summary>服务端下发角色信息卡（仅 WebSocket 下行）</summary>
    PlayerCard = 28,
    /// <summary>服务端下发传书邮件红点摘要（仅 WebSocket 下行，含 ForceRedDot 零扇出标记）</summary>
    MailSummary = 29,
    /// <summary>服务端下发每日签到摘要（仅 WebSocket Hello 握手下行）</summary>
    CheckinSummary = 30,
    /// <summary>客户端设置一条传音的本人点赞状态（仅 WebSocket 上行）</summary>
    ChatLikeSet = 31,
    /// <summary>服务端下发传音的点赞状态与版本（仅 WebSocket 下行）</summary>
    ChatLikeChanged = 32,
    /// <summary>服务端下发道友论坛未读提问回复红点摘要（仅 WebSocket 下行）</summary>
    ForumSummary = 33,
    /// <summary>仅变更社交视图中的附近道友、好友和队员状态，基线为上一份成功入队的社交帧。</summary>
    SocialPresenceDelta = 34
}

/// <summary>信封内有效载荷的编码格式</summary>
public enum WireCodec : byte
{
    /// <summary>无编码/裸二进制</summary>
    None = 0,
    /// <summary>UTF-8 JSON 文本载荷</summary>
    Json = 1,
    /// <summary>Protobuf 二进制载荷（预留）</summary>
    Protobuf = 2
}

/// <summary>
/// 统一 WebSocket / 内部通信二进制信封。
/// 报头共 36 字节：Magic(4B) + Version(2B) + Type(1B) + Codec(1B) + RequestId(16B) + Sequence(8B) + PayloadLength(4B)。
/// 领域层不感知该类型，由传输边界层按 Codec 解释。
/// </summary>
/// <param name="ProtocolVersion">协议版本号</param>
/// <param name="MessageType">信封消息类型</param>
/// <param name="RequestId">请求唯一标识</param>
/// <param name="Sequence">单调递增序列号</param>
/// <param name="Codec">有效载荷编码格式</param>
/// <param name="Payload">序列化后的有效载荷字节</param>
public readonly record struct WireEnvelope(
    ushort ProtocolVersion,
    WireMessageType MessageType,
    Guid RequestId,
    long Sequence,
    WireCodec Codec,
    ReadOnlyMemory<byte> Payload)
{
    /// <summary>
    /// 创建并校验 <see cref="WireEnvelope"/> 实例。
    /// </summary>
    /// <param name="messageType">信封消息类型</param>
    /// <param name="requestId">请求唯一标识</param>
    /// <param name="sequence">单调递增序列号</param>
    /// <param name="payload">序列化后的有效载荷字节</param>
    /// <param name="codec">有效载荷编码格式，默认为 JSON</param>
    /// <param name="version">协议版本号，默认为当前主版本</param>
    /// <returns>构造完成的 <see cref="WireEnvelope"/> 实例</returns>
    /// <exception cref="ProtocolException">协议帧参数无效时抛出</exception>
    public static WireEnvelope Create(WireMessageType messageType, Guid requestId, long sequence, ReadOnlyMemory<byte> payload, WireCodec codec = WireCodec.Json, ushort version = ProtocolConstants.CurrentVersion) =>
        version == 0 || !Enum.IsDefined(messageType) || !Enum.IsDefined(codec) || requestId == Guid.Empty || sequence < 0 || payload.Length > ProtocolConstants.MaxFrameBytes
            ? throw new ProtocolException("协议帧参数无效。")
            : new(version, messageType, requestId, sequence, codec, payload);

    /// <summary>
    /// 使用 JSON 序列化值并创建 <see cref="WireEnvelope"/>。
    /// </summary>
    /// <param name="messageType">信封消息类型</param>
    /// <param name="requestId">请求唯一标识</param>
    /// <param name="sequence">单调递增序列号</param>
    /// <param name="value">需要 JSON 序列化的业务对象</param>
    /// <returns>JSON 编码后的 <see cref="WireEnvelope"/> 实例</returns>
    public static WireEnvelope Json<T>(WireMessageType messageType, Guid requestId, long sequence, T value)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(value, ProtocolJson.Options);
        return Create(messageType, requestId, sequence, bytes, WireCodec.Json);
    }
}


/// <summary>协议异常，用于协议参数校验或编解码失败场景。</summary>
/// <param name="message">异常消息</param>
public sealed class ProtocolException(string message) : Exception(message);

/// <summary>
/// 二进制网络信封编码与解码编解码器。
/// 采用大端字节序（Big Endian）写入 36 字节定长报头，后续紧跟负载。
/// 魔数：0x44485731 (ASCII "DHW1" = DaoHua Wire v1)。
/// </summary>
public static class WireEnvelopeCodec
{
    // 同步编码复用本线程的临时空间。最终帧仍独占字节数组，发送队列不持有借来的内存。
    [ThreadStatic] private static ArrayBufferWriter<byte>? _jsonBuffer;

    private const int MaxRetainedBufferBytes = 256 * 1024;
    private const uint Magic = 0x44485731; // DHW1
    private const int HeaderBytes = 4 + 2 + 1 + 1 + 16 + 8 + 4;

    /// <summary>将 <see cref="WireEnvelope"/> 结构打包为完整的网络二进制字节数组</summary>
    /// <param name="envelope">待编码的信封实例</param>
    /// <returns>包含 36 字节报头和负载的完整字节数组</returns>
    /// <exception cref="ProtocolException">协议帧参数无效时抛出</exception>
    public static byte[] Encode(in WireEnvelope envelope)
    {
        if (envelope.ProtocolVersion != ProtocolConstants.CurrentVersion
            || !Enum.IsDefined(envelope.MessageType)
            || !Enum.IsDefined(envelope.Codec)
            || envelope.RequestId == Guid.Empty
            || envelope.Sequence < 0
            || envelope.Payload.Length > ProtocolConstants.MaxFrameBytes)
        {
            throw new ProtocolException("协议帧参数无效。");
        }

        return WriteFrame(envelope);
    }

    private static byte[] WriteFrame(in WireEnvelope envelope)
    {
        var output = new byte[HeaderBytes + envelope.Payload.Length];
        BinaryPrimitives.WriteUInt32BigEndian(output.AsSpan(0, 4), Magic);
        BinaryPrimitives.WriteUInt16BigEndian(output.AsSpan(4, 2), envelope.ProtocolVersion);
        output[6] = (byte)envelope.MessageType;
        output[7] = (byte)envelope.Codec;
        envelope.RequestId.TryWriteBytes(output.AsSpan(8, 16));
        BinaryPrimitives.WriteInt64BigEndian(output.AsSpan(24, 8), envelope.Sequence);
        BinaryPrimitives.WriteInt32BigEndian(output.AsSpan(32, 4), envelope.Payload.Length);
        envelope.Payload.Span.CopyTo(output.AsSpan(HeaderBytes));
        return output;
    }

    /// <summary>
    /// 在可复用的临时空间写入 JSON，再由统一的信封编码器交付完整帧。
    /// </summary>
    /// <param name="messageType">信封消息类型</param>
    /// <param name="requestId">请求唯一标识</param>
    /// <param name="sequence">单调递增序列号</param>
    /// <param name="value">需要 JSON 序列化的业务对象</param>
    /// <param name="version">协议版本号，默认为当前主版本</param>
    /// <returns>JSON 编码后的完整字节数组</returns>
    /// <exception cref="ProtocolException">协议帧参数无效或超过最大帧大小时抛出</exception>
    public static byte[] EncodeJson<T>(WireMessageType messageType, Guid requestId, long sequence, T value, ushort version = ProtocolConstants.CurrentVersion)
    {
        if (version != ProtocolConstants.CurrentVersion
            || !Enum.IsDefined(messageType)
            || requestId == Guid.Empty
            || sequence < 0)
        {
            throw new ProtocolException("协议帧参数无效。");
        }

        var buffer = _jsonBuffer ?? new ArrayBufferWriter<byte>(4096);
        _jsonBuffer = null; // 自定义转换器或属性读取可以同步编码另一条消息。
        try
        {
            using (var writer = new Utf8JsonWriter(buffer))
                JsonSerializer.Serialize(writer, value, ProtocolJson.Options);
            if (buffer.WrittenCount > ProtocolConstants.MaxFrameBytes)
                throw new ProtocolException("协议帧超过最大大小。");

            return WriteFrame(new WireEnvelope(version, messageType, requestId, sequence, WireCodec.Json, buffer.WrittenMemory));
        }
        finally
        {
            // 覆盖常规快照和 500 人附近列表。偶发超大帧不应长期占住每条工作线程的内存。
            if (buffer.Capacity <= MaxRetainedBufferBytes)
            {
                buffer.Clear();
                _jsonBuffer = buffer;
            }
        }
    }

    /// <summary>
    /// 尝试从字节流解析二进制协议帧；格式非法或魔数不匹配时返回 false，不抛异常。
    /// </summary>
    /// <param name="bytes">待解析的二进制数据</param>
    /// <param name="envelope">解析成功时输出的 <see cref="WireEnvelope"/> 实例</param>
    /// <returns>解析成功返回 true，否则返回 false</returns>
    public static bool TryDecode(ReadOnlySpan<byte> bytes, out WireEnvelope envelope)
    {
        if (!TryReadHeader(bytes, out envelope)) return false;
        envelope = envelope with { Payload = bytes[HeaderBytes..].ToArray() };
        return true;
    }

    /// <summary>借用输入内存中的载荷；调用方必须保持输入有效直至信封处理结束。</summary>
    public static bool TryDecodeBorrowed(ReadOnlyMemory<byte> bytes, out WireEnvelope envelope)
    {
        if (!TryReadHeader(bytes.Span, out envelope)) return false;
        envelope = envelope with { Payload = bytes[HeaderBytes..] };
        return true;
    }

    private static bool TryReadHeader(ReadOnlySpan<byte> bytes, out WireEnvelope envelope)
    {
        envelope = default;
        if (bytes.Length < HeaderBytes || bytes.Length > HeaderBytes + ProtocolConstants.MaxFrameBytes) return false;
        if (BinaryPrimitives.ReadUInt32BigEndian(bytes[..4]) != Magic) return false;
        var version = BinaryPrimitives.ReadUInt16BigEndian(bytes.Slice(4, 2));
        var type = (WireMessageType)bytes[6];
        var codec = (WireCodec)bytes[7];
        if (!Enum.IsDefined(type) || !Enum.IsDefined(codec)) return false;
        var requestId = new Guid(bytes.Slice(8, 16));
        var sequence = BinaryPrimitives.ReadInt64BigEndian(bytes.Slice(24, 8));
        var payloadLength = BinaryPrimitives.ReadInt32BigEndian(bytes.Slice(32, 4));
        if (version != ProtocolConstants.CurrentVersion || requestId == Guid.Empty || sequence < 0 || payloadLength < 0 || payloadLength > ProtocolConstants.MaxFrameBytes || payloadLength != bytes.Length - HeaderBytes) return false;
        envelope = new WireEnvelope(version, type, requestId, sequence, codec, ReadOnlyMemory<byte>.Empty);
        return true;
    }

    /// <summary>
    /// 解码二进制帧，失败时抛出 <see cref="ProtocolException"/>。
    /// </summary>
    /// <param name="bytes">待解码的二进制数据</param>
    /// <returns>解析后的 <see cref="WireEnvelope"/> 实例</returns>
    /// <exception cref="ProtocolException">协议帧格式无效时抛出</exception>
    public static WireEnvelope Decode(ReadOnlySpan<byte> bytes) =>
        TryDecode(bytes, out var envelope) ? envelope : throw new ProtocolException("协议帧格式无效。");

    /// <summary>
    /// 反序列化信封内的 JSON 有效载荷为强类型对象。
    /// </summary>
    /// <param name="envelope">包含 JSON 负载的信封</param>
    /// <param name="value">反序列化成功时输出的强类型对象</param>
    /// <returns>反序列化成功返回 true，否则返回 false</returns>
    public static bool TryDeserializeJson<T>(in WireEnvelope envelope, out T? value)
    {
        value = default;
        if (envelope.Codec != WireCodec.Json) return false;
        try
        {
            value = JsonSerializer.Deserialize<T>(envelope.Payload.Span, ProtocolJson.Options);
            return value is not null;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}

/// <summary>网络传输统一 JSON 序列化选项（小驼峰命名、忽略 null 属性）</summary>
public static class ProtocolJson
{
    /// <summary>获取协议层共享的 JSON 序列化选项</summary>
    public static JsonSerializerOptions Options { get; } = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DictionaryKeyPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        WriteIndented = false
    };
}

/// <summary>
/// string→double 参数字典转换器：线上键格式保持 camelCase（与 DictionaryKeyPolicy 写侧行为一致），
/// 读侧对键做 camelCase 归一化。DictionaryKeyPolicy 仅在写侧生效，直接回传的键会归一化对齐，
/// 修复序列化→反序列化→再序列化键不一致的 round-trip 不对称。
/// </summary>
public sealed class CamelCaseKeyDoubleDictionaryConverter : JsonConverter<IReadOnlyDictionary<string, double>>
{
    /// <summary>
    /// 读取 JSON 对象，将键统一归一化为 camelCase 后构建 double 参数字典。
    /// </summary>
    /// <param name="reader">UTF-8 JSON 读取器</param>
    /// <param name="typeToConvert">目标转换类型</param>
    /// <param name="options">当前序列化选项</param>
    /// <returns>归一化后的只读参数字典；若 JSON 为 null 则返回 null</returns>
    /// <exception cref="JsonException">JSON 格式或值类型非法时抛出</exception>
    public override IReadOnlyDictionary<string, double>? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.Null) return null;
        if (reader.TokenType != JsonTokenType.StartObject)
            throw new JsonException("参数字典载荷必须是 JSON 对象。");
        var values = new Dictionary<string, double>();
        while (reader.Read())
        {
            if (reader.TokenType == JsonTokenType.EndObject) return values;
            if (reader.TokenType != JsonTokenType.PropertyName)
                throw new JsonException("参数字典载荷出现未知 token。");
            var key = reader.GetString()!;
            reader.Read();
            if (reader.TokenType != JsonTokenType.Number)
                throw new JsonException($"参数 {key} 的值必须是数字。");
            values[JsonNamingPolicy.CamelCase.ConvertName(key)] = reader.GetDouble();
        }
        throw new JsonException("参数字典对象未闭合。");
    }

    /// <summary>
    /// 将 double 参数字典的键统一转换为 camelCase 后写入 JSON 对象。
    /// </summary>
    /// <param name="writer">UTF-8 JSON 写入器</param>
    /// <param name="value">待写入的只读参数字典</param>
    /// <param name="options">当前序列化选项</param>
    public override void Write(Utf8JsonWriter writer, IReadOnlyDictionary<string, double> value, JsonSerializerOptions options)
    {
        writer.WriteStartObject();
        foreach (var pair in value)
            writer.WriteNumber(JsonNamingPolicy.CamelCase.ConvertName(pair.Key), pair.Value);
        writer.WriteEndObject();
    }
}

/// <summary>握手问候请求载荷</summary>
/// <param name="ClientVersion">客户端版本号</param>
/// <param name="GameDataFingerprint">客户端本地游戏数据指纹；与服务端不一致时握手将收到 GAME_DATA_MISMATCH 错误，可选</param>
/// <param name="DeviceFingerprint">辅助浏览器指纹（客户端特征摘要），可选；默认由设备 ID 提供稳定额度锚点</param>
/// <param name="DeviceConfigHash">设备配置摘要，只参与综合风险评分，不单独证明唯一设备。</param>
/// <param name="DeviceId">持久设备标识，服务端设备 Cookie 优先。</param>
/// <param name="ModuleDeclaration">客户端扩展模块声明，可选；启用了会话准入模块的服务端据此拒绝未携带声明的客户端构建。</param>
public sealed record HelloRequest(string ClientVersion, string? GameDataFingerprint = null, string? DeviceFingerprint = null,
    string? DeviceConfigHash = null, string? DeviceId = null, string? ModuleDeclaration = null);
/// <summary>防多开子系统下发给客户端的功能开关</summary>
/// <param name="TabGuardEnabled">是否启用前端多标签页互斥守卫</param>
public sealed record AntiMultiOpenConfigDto(bool TabGuardEnabled);
/// <summary>在线与挂机修士统计 DTO</summary>
/// <param name="OnlineCount">当前在线挂机人数</param>
/// <param name="OfflineIdleCount">当前48小时内离线挂机人数</param>
/// <param name="NodeDuelCombatTeamCount">当前节点开启斗法并且正在战斗的队伍总数（缺省为 0）</param>
/// <param name="OfflineCount">当前完全离线（非挂机）修士人数（缺省为 0）</param>
/// <param name="NodeDuelCombatTeamsByBracket">当前节点各难度区间斗法队伍数列表 [默认, T1~T3, T4~T5]</param>
public sealed record PresenceStatsDto(int OnlineCount, int OfflineIdleCount, int NodeDuelCombatTeamCount = 0, int OfflineCount = 0, IReadOnlyList<int>? NodeDuelCombatTeamsByBracket = null);

/// <summary>心跳应答 Pong 载荷</summary>
/// <param name="ServerTime">服务端当前时间戳</param>
/// <param name="OnlineCount">当前在线挂机人数</param>
/// <param name="OfflineIdleCount">当前48小时内离线挂机人数</param>
/// <param name="NodeDuelCombatTeamCount">当前节点开启斗法并且正在战斗的队伍总数（缺省为 0）</param>
/// <param name="OfflineCount">当前完全离线（非挂机）修士人数（缺省为 0）</param>
/// <param name="NodeDuelCombatTeamsByBracket">当前节点各难度区间斗法队伍数列表 [默认, T1~T3, T4~T5]</param>
public sealed record PongResponse(DateTimeOffset ServerTime, int OnlineCount = 0, int OfflineIdleCount = 0, int NodeDuelCombatTeamCount = 0, int OfflineCount = 0, IReadOnlyList<int>? NodeDuelCombatTeamsByBracket = null);

/// <summary>同设备单活限制下被强制下线（转为彻底离线）的同设备旧账号摘要</summary>
/// <param name="PlayerId">被下线的角色 ID</param>
/// <param name="Account">被下线的登录账号名</param>
/// <param name="DisplayName">被下线的角色道号</param>
public sealed record EvictedDeviceAccountDto(Guid PlayerId, string Account, string DisplayName);

/// <summary>握手问候应答载荷</summary>
/// <param name="ServerVersion">服务端版本号</param>
/// <param name="ProtocolVersion">协议版本号</param>
/// <param name="GameDataFingerprint">游戏数据指纹</param>
/// <param name="ServerSequence">服务端当前序列号</param>
/// <param name="AntiMultiOpen">防多开功能开关，可选</param>
/// <param name="PresenceStats">在线与离线挂机人数统计，可选</param>
/// <param name="EvictedAccounts">本次登录或握手触发同设备单活限制后，被强制下线并停止离线挂机的同设备账号列表，可选</param>
public sealed record HelloResponse(string ServerVersion, ushort ProtocolVersion, string GameDataFingerprint, long ServerSequence, AntiMultiOpenConfigDto? AntiMultiOpen = null, PresenceStatsDto? PresenceStats = null, IReadOnlyList<EvictedDeviceAccountDto>? EvictedAccounts = null);
/// <summary>服务端应用版本信息 DTO</summary>
/// <param name="Version">服务端构建或发布版本</param>
/// <param name="GameDataFingerprint">游戏数据指纹</param>
/// <param name="ProtocolVersion">协议版本号</param>
public sealed record ServerVersionDto(string Version, string GameDataFingerprint, ushort ProtocolVersion);
/// <summary>玩家持久化头 DTO</summary>
/// <param name="PlayerId">玩家唯一标识</param>
/// <param name="StateVersion">状态版本号</param>
/// <param name="SchemaVersion">分段 schema 版本号</param>
/// <param name="LastSimulatedAt">最近一次模拟推进时间</param>
/// <param name="GameDataFingerprint">游戏数据指纹</param>
/// <param name="Checksum">数据校验和</param>
/// <param name="UpdatedAt">头信息更新时间</param>
public sealed record PlayerHeadDto(
    string PlayerId,
    long StateVersion,
    int SchemaVersion,
    DateTimeOffset LastSimulatedAt,
    string GameDataFingerprint,
    string Checksum,
    DateTimeOffset UpdatedAt)
{
    /// <summary>可解码本快照的最老客户端 schema 版本（additive 升级不下抬读者地板）；缺省等同 <see cref="SchemaVersion"/>。</summary>
    public int? MinReaderSchemaVersion { get; init; }
}

/// <summary>已规范化编码的 UTF-8 JSON 片段：序列化时零解析直接透传，避免 JsonDocument.Parse/Clone 往返。</summary>
[JsonConverter(typeof(RawJsonPayloadConverter))]
public readonly record struct RawJsonPayload(ReadOnlyMemory<byte> Utf8Bytes);

/// <summary><see cref="RawJsonPayload"/> 序列化透传转换器。</summary>
public sealed class RawJsonPayloadConverter : JsonConverter<RawJsonPayload>
{
    /// <summary>将当前 JSON 值节点解析并重新序列化为规范化 UTF-8 字节片段。</summary>
    public override RawJsonPayload Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        using var doc = JsonDocument.ParseValue(ref reader);
        return new RawJsonPayload(JsonSerializer.SerializeToUtf8Bytes(doc.RootElement, options));
    }

    /// <summary>将已规范化 UTF-8 字节直接写入 JSON 流（跳过二次校验以实现零解析透传）。</summary>
    public override void Write(Utf8JsonWriter writer, RawJsonPayload value, JsonSerializerOptions options)
        => writer.WriteRawValue(value.Utf8Bytes.Span, skipInputValidation: true);
}

/// <summary>玩家分段快照载荷 DTO</summary>
/// <param name="Section">分段标识名</param>
/// <param name="SectionVersion">分段数据版本号</param>
/// <param name="SchemaVersion">分段 schema 版本号</param>
/// <param name="Data">分段业务载荷（服务端由 <see cref="RawJsonPayload"/> 直接透传规范化 JSON；反序列化时呈 <see cref="JsonElement"/>）</param>
/// <param name="Checksum">规范化 JSON 字节的 SHA-256（小写 hex，供服务端增量 diff 使用）</param>
/// <param name="UpdatedAt">分段更新时间</param>
public sealed record PlayerSectionDto(
    string Section,
    long SectionVersion,
    int SchemaVersion,
    object Data,
    string Checksum,
    DateTimeOffset UpdatedAt)
{
    /// <summary>可解码本分段的最老客户端 schema 版本；缺省等同 <see cref="SchemaVersion"/>。增量快照无头元数据，读者地板必须随分段自带。</summary>
    public int? MinReaderSchemaVersion { get; init; }
}

/// <summary>法宝槽配置与角色共享储灵。卸下时法宝上限为零，余额保留。</summary>
public sealed record FabaoDto(string FabaoItemId, double JindanThreshold, double FabaoThreshold, bool FabaoEnabled,
    double JindanMana, double MaxJindanMana, double FabaoMana, double MaxFabaoMana, int FabaoEnhancementLevel = 0);

/// <summary>玩家全量快照 DTO（包含全部分段及资产钱包列表）</summary>
/// <param name="PlayerId">玩家唯一标识</param>
/// <param name="DisplayName">展示名称</param>
/// <param name="LastSimulatedAt">最近一次模拟推进时间</param>
/// <param name="StateVersion">状态版本号</param>
/// <param name="Head">玩家持久化头</param>
/// <param name="Sections">全部分段快照列表</param>
/// <param name="Assets">资产钱包列表</param>
/// <param name="Fabao">当前法宝配置及储灵</param>
public sealed record PlayerSnapshotDto(
    string PlayerId,
    string DisplayName,
    DateTimeOffset LastSimulatedAt,
    long StateVersion,
    PlayerHeadDto Head,
    IReadOnlyList<PlayerSectionDto> Sections,
    IReadOnlyList<AssetBalanceDto> Assets,
    FabaoDto Fabao);

/// <summary>
/// 玩家增量快照 DTO（仅携带本次变更的分段与受影响资产）。
/// LastSimulatedAt 必须随每个增量下发：浏览器以「服务端权威时刻 + 本地单调流逝」推算进度，
/// 缺少该字段会让服务端时钟锚点停留在最后一次全量快照，倒计时与进度条偏移会随时间线性累积。
/// </summary>
/// <param name="PlayerId">玩家唯一标识</param>
/// <param name="StateVersion">状态版本号</param>
/// <param name="LastSimulatedAt">最近一次模拟推进时间</param>
/// <param name="ChangedSections">本次变更的分段快照列表</param>
/// <param name="Fabao">跨配装与资源分段的实时投影。与已入队基线一致时省略，卸下时显式下发空槽。</param>
/// <param name="ChangedAssets">本次变更的资产余额列表，可选</param>
/// <param name="DisplayName">当前道号：身份标量不属任何分段，随增量透传使改名无需等待全量快照，可选</param>
public sealed record PlayerSnapshotDeltaDto(
    string PlayerId,
    long StateVersion,
    DateTimeOffset LastSimulatedAt,
    IReadOnlyList<PlayerSectionDto> ChangedSections,
    FabaoDto? Fabao,
    IReadOnlyList<AssetBalanceDto>? ChangedAssets = null,
    string? DisplayName = null);

/// <summary>行动排队意图请求 DTO</summary>
/// <param name="RequestId">请求唯一标识，客户端幂等键</param>
/// <param name="ActionId">行动配置 ID</param>
/// <param name="RepeatCount">计划重复次数；必须为 [1, 1_000_000] 内的整数，或特殊值 -1 表示无限循环直至玩家取消/资源断绝</param>
/// <param name="TargetNodeId">目标节点标识，可选</param>
/// <param name="Parameters">额外参数字典，可选（强化目标等级走 <c>targetLevel</c> 键）</param>
/// <param name="PvpEnabled">斗法开关：玩家同意参与 PVP 匹配，仅对战斗遭遇行动生效</param>
/// <param name="TargetItemId">目标物品标识，可选；强化行动必填目标装备</param>
/// <param name="AuxItemId">辅助物品标识，可选；强化行动用于指定护符等辅助消耗品</param>
/// <param name="Difficulty">讨伐/秘境难度等级：野外 0~5（默认 0，T1~T5 为 1~5），秘境 0~11（普通/困难/噩梦/现世/凡阶~帝阶）</param>
/// <param name="Priority">优先插队开关：为 true 时将行动直接插到队首（Index 0），原队首行动挂起，后续队列完整保留</param>
/// <param name="PresetId">发起人所选配装预设 ID，可选；缺省不切换</param>
/// <param name="BossPresetId">讨伐妖王轮次预设 ID；缺省沿用普通装配</param>
/// <param name="DuelPresetId">开启斗法的讨伐匹配成功时使用的预设 ID；缺省沿用普通装配</param>
/// <param name="AnchorNodeId">入队锚点（行动开始地点），可选；缺省按入队时所在地推导，异地历练预约入队时显式指定目标大世界节点</param>
/// <param name="Yuanshen">投递至元婴或元神的独立队列。</param>
public sealed record ActionIntentRequest(
    string RequestId,
    string ActionId,
    double RepeatCount = 1,
    string? TargetNodeId = null,
    [property: JsonConverter(typeof(CamelCaseKeyDoubleDictionaryConverter))] IReadOnlyDictionary<string, double>? Parameters = null,
    bool PvpEnabled = false,
    string? TargetItemId = null,
    string? AuxItemId = null,
    int Difficulty = 0,
    bool Priority = false,
    Guid? PresetId = null,
    Guid? BossPresetId = null,
    Guid? DuelPresetId = null,
    string? AnchorNodeId = null,
    bool Yuanshen = false);

/// <summary>行动排队意图应答 DTO</summary>
/// <param name="RequestId">请求唯一标识</param>
/// <param name="ActionInstanceId">行动实例标识</param>
/// <param name="ActionId">行动配置 ID</param>
/// <param name="EnqueuedAt">入队时间</param>
/// <param name="RemainingRepeats">剩余重复次数；-1 表示该行动处于无限循环，结算后不会自动出队</param>
/// <param name="Accepted">服务端是否已接受并执行入队</param>
/// <param name="Status">处置状态（queued/rejected）</param>
/// <param name="Message">状态说明或拒绝原因</param>
public sealed record ActionIntentResponse(
    string RequestId,
    string ActionInstanceId,
    string ActionId,
    DateTimeOffset EnqueuedAt,
    double RemainingRepeats,
    bool Accepted = true,
    string Status = "queued",
    string? Message = null);

/// <summary>
/// WebSocket/HTTP 共用的玩家命令载荷。信封已经提供 RequestId 时，载荷中的 RequestId 仍需一致，
/// 以便 JSON 日志、重试和客户端幂等键在脱离信封后仍可追踪。
/// </summary>
/// <param name="RequestId">请求唯一标识，客户端幂等键</param>
/// <param name="Command">命令名称</param>
/// <param name="Payload">命令 JSON 载荷</param>
/// <param name="ExpectedStateVersion">客户端期望的服务端状态版本；大于 0 时若与服务端当前版本不符将返回 STATE_VERSION_CONFLICT，0 表示不做乐观并发校验</param>
public sealed record CommandEnvelopeDto(
    string RequestId,
    string Command,
    JsonElement Payload,
    long ExpectedStateVersion = 0);

/// <summary>随机定向觉醒命令的业务载荷；未选择主标签时使用全池。</summary>
public sealed record TraitAwakenRequestDto(int Quantity, string CatalogRevision, IReadOnlyList<string>? MainTagIds = null);

/// <summary>自选觉醒命令的业务载荷；一次批量只注入同一个特质。</summary>
public sealed record TraitAwakenChoiceRequestDto(int Quantity, string CatalogRevision, string TraitId);

/// <summary>副标签 ID 与可用于无本地译文时的显示名。</summary>
public sealed record TraitSecondaryTagDto(string Id, string Name);

/// <summary>供觉醒预览与图鉴共用的公开特质定义，不含玩家进度。</summary>
public sealed record TraitCatalogEntryDto(
    string TraitId, string Name, int Quality, int Cost, string Description,
    IReadOnlyList<string> MainTagIds, IReadOnlyList<string> SecondaryTagIds);

/// <summary>特质目录的内容版本独立于战斗目录指纹。</summary>
public sealed record TraitCatalogDto(
    string Revision, int MaxBatchQuantity, IReadOnlyList<string> MainTagIds,
    IReadOnlyList<TraitSecondaryTagDto> SecondaryTags, IReadOnlyList<TraitCatalogEntryDto> Traits);

/// <summary>命令回执快照形态常量（与前端 CommandResultSnapshotForm 严格一一对应）。</summary>
public static class CommandResultSnapshotForms
{
    /// <summary>全量快照（PlayerSnapshotDto）：触及集不可判定（失败/幂等重放）或无推送基线的兜底形态。</summary>
    public const string Snapshot = "snapshot";
    /// <summary>增量快照（PlayerSnapshotDeltaDto）：本次命令触及分段差集 + 派生候选经推送基线校验和裁决。</summary>
    public const string Delta = "delta";
}

/// <summary>通用命令回执；失败时不返回内部异常或存储细节。</summary>
/// <param name="RequestId">请求唯一标识</param>
/// <param name="Succeeded">命令是否执行成功</param>
/// <param name="Code">业务结果代码</param>
/// <param name="Message">可展示给用户的提示消息</param>
/// <param name="StateVersion">服务端当前状态版本</param>
/// <param name="SnapshotForm">回执快照形态：<see cref="CommandResultSnapshotForms.Snapshot"/> 全量 / <see cref="CommandResultSnapshotForms.Delta"/> 增量</param>
/// <param name="Snapshot">按 SnapshotForm 解释为全量或增量。已投递相同状态或回执落后于推送基线时省略，仅确认命令结果。</param>
public sealed record CommandResultDto(
    string RequestId,
    bool Succeeded,
    string Code,
    string Message,
    long StateVersion,
    string SnapshotForm,
    JsonElement? Snapshot = null,
    JsonElement? Data = null);

/// <summary>特质觉醒结果条目。</summary>
/// <param name="TraitId">特质 ID</param>
/// <param name="Level">觉醒/提升后的等级</param>
/// <param name="Exp">当前剩余经验</param>
/// <param name="LeveledUp">本次是否升级</param>
/// <param name="IsNew">是否为首次觉醒解锁</param>
public sealed record AwakenedTraitResultDto(string TraitId, int Level, int Exp, bool LeveledUp, bool IsNew);

/// <summary>系统商店货架条目（GET /api/v1/players/{playerId}/shop 返回项）。</summary>
/// <param name="OfferId">商品标识。</param>
/// <param name="ItemId">发放的物品标识。</param>
/// <param name="UnitPrice">单价（灵石）。</param>
/// <param name="DailyLimit">每日限购件数；null 表示不按日限购。</param>
/// <param name="WeeklyLimit">每周限购件数；null 表示不按周限购。</param>
/// <param name="PurchasedToday">当日已购件数（不限购商品按实际成交件数展示）。</param>
public sealed record ShopOfferDto(string OfferId, string ItemId, double UnitPrice, int? DailyLimit, int PurchasedToday,
    int? BaseDailyLimit = null, int? WeeklyLimit = null, int PurchasedThisWeek = 0, int? BaseWeeklyLimit = null);

/// <summary>系统商店货架状态：当日与当周自然序号及全部商品的限购进度。</summary>
/// <param name="DayIndex">UTC+8 自然日序号。</param>
/// <param name="WeekIndex">UTC+8 自然周序号，周一零点切换。</param>
/// <param name="Offers">商品与限购进度。</param>
/// <param name="MonthlyCardActive">当前玩家是否处于月卡生效期。</param>
public sealed record ShopStateDto(long DayIndex, long WeekIndex, IReadOnlyList<ShopOfferDto> Offers, bool MonthlyCardActive = false);

/// <summary>资产持有余额传输 DTO</summary>
/// <param name="AssetId">资产配置 ID</param>
/// <param name="Variant">资产变体，可选</param>
/// <param name="Quantity">当前持有数量</param>
/// <param name="Version">资产版本号</param>
public sealed record AssetBalanceDto(string AssetId, string? Variant, double Quantity, long Version);
/// <summary>资产变动差量传输 DTO</summary>
/// <param name="AssetId">资产配置 ID</param>
/// <param name="Variant">资产变体，可选</param>
/// <param name="QuantityDelta">数量变动值</param>
/// <param name="Reason">变动原因</param>
/// <param name="InstanceId">关联实例标识，可选</param>
public sealed record AssetDeltaDto(string AssetId, string? Variant, double QuantityDelta, string Reason, string? InstanceId = null);

/// <summary>坊市挂单操作请求 DTO</summary>
/// <param name="RequestId">请求唯一标识</param>
/// <param name="OrderId">订单唯一标识</param>
/// <param name="AssetId">资产配置 ID</param>
/// <param name="Variant">资产变体，可选</param>
/// <param name="Side">买卖方向（buy/sell，服务端解析大小写不敏感）</param>
/// <param name="Price">挂单单价</param>
/// <param name="Quantity">挂单数量</param>
public sealed record MarketOrderRequestDto(
    string RequestId,
    string OrderId,
    string AssetId,
    string? Variant,
    string Side,
    double Price,
    double Quantity);

/// <summary>云游散修对单笔挂单的传音议价载荷 DTO</summary>
/// <param name="OrderId">关联挂单 ID</param>
/// <param name="Status">议价状态（pending=待回应 / accepting=5秒交割中）</param>
/// <param name="NpcName">云游散修统一署名</param>
/// <param name="Side">原挂单方向（buy/sell）</param>
/// <param name="QuotedPrice">云游散修给出的真实可成交单价（灵石）</param>
/// <param name="MaxQuantity">云游散修本次最多可交易的数量</param>
/// <param name="Message">修仙传音议价文案</param>
/// <param name="CreatedAt">传音生成时间</param>
/// <param name="ExpiresAt">议价有效期截止时间</param>
/// <param name="AcceptedAt">玩家同意议价并开启 5 秒交割的时刻；pending 时为 null</param>
/// <param name="SettleAt">预计完成 5 秒交割的时刻；pending 时为 null</param>
/// <param name="ServerNow">服务端当前权威时刻（供前端校准 5 秒平滑进度条）</param>
public sealed record MarketNpcOfferDto(
    string OrderId,
    string Status,
    string NpcName,
    string Side,
    double QuotedPrice,
    double MaxQuantity,
    string Message,
    DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt,
    DateTimeOffset? AcceptedAt,
    DateTimeOffset? SettleAt,
    DateTimeOffset ServerNow);

/// <summary>玩家待处理云游散修传音议价红点摘要 DTO</summary>
/// <param name="PendingCount">待玩家确认的议价数量</param>
/// <param name="AcceptingCount">正在 5 秒交割中的议价数量</param>
public sealed record MarketNpcOfferSummaryDto(int PendingCount, int AcceptingCount);

/// <summary>接受云游散修传音议价后的结算反馈 DTO</summary>
/// <param name="Settled">是否已完成交割（false 表示尚未到达 settleAt，仍在交割中）</param>
/// <param name="FilledQuantity">实际成交数量</param>
/// <param name="ExecutionPrice">实际成交单价</param>
/// <param name="Message">提示文案</param>
/// <param name="Offer">交割中时返回当前议价进度快照；已交割完为 null</param>
public sealed record MarketNpcOfferSettleResponseDto(
    bool Settled,
    double FilledQuantity,
    double ExecutionPrice,
    string Message,
    MarketNpcOfferDto? Offer = null);

/// <summary>坊市订单详情传输 DTO</summary>
/// <param name="OrderId">订单唯一标识</param>
/// <param name="OwnerId">挂单者玩家标识</param>
/// <param name="AssetId">资产配置 ID</param>
/// <param name="Variant">资产变体，可选</param>
/// <param name="Side">买卖方向</param>
/// <param name="Price">挂单单价</param>
/// <param name="OriginalQuantity">原始挂单数量</param>
/// <param name="RemainingQuantity">剩余未成交数量</param>
/// <param name="Status">订单状态（active/partially_filled/filled/cancelled/expired）</param>
/// <param name="Sequence">订单序列号</param>
/// <param name="CreatedAt">创建时间</param>
/// <param name="ExpiresAt">到期时间；无期限订单为 null</param>
/// <param name="NpcOffer">云游散修对该订单发起的传音议价（无议价时为 null）</param>
public sealed record MarketOrderDto(
    string OrderId,
    string OwnerId,
    string AssetId,
    string? Variant,
    string Side,
    double Price,
    double OriginalQuantity,
    double RemainingQuantity,
    string Status,
    long Sequence,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ExpiresAt,
    MarketNpcOfferDto? NpcOffer = null);

/// <summary>坊市撮合成交明细 DTO</summary>
/// <param name="TradeId">成交唯一标识</param>
/// <param name="BuyOrderId">买入订单标识</param>
/// <param name="SellOrderId">卖出订单标识</param>
/// <param name="BuyerId">买方玩家标识</param>
/// <param name="SellerId">卖方玩家标识</param>
/// <param name="AssetId">资产配置 ID</param>
/// <param name="Variant">资产变体，可选</param>
/// <param name="Price">成交价</param>
/// <param name="Quantity">成交数量</param>
/// <param name="TradedAt">成交时间</param>
public sealed record MarketFillDto(
    string TradeId,
    string BuyOrderId,
    string SellOrderId,
    string BuyerId,
    string SellerId,
    string AssetId,
    string? Variant,
    double Price,
    double Quantity,
    DateTimeOffset TradedAt);

/// <summary>坊市盘口深度传输 DTO</summary>
/// <param name="AssetId">资产配置 ID</param>
/// <param name="Variant">资产变体，可选</param>
/// <param name="Asks">卖方档位列表</param>
/// <param name="Bids">买方档位列表</param>
/// <param name="Version">盘口版本号</param>
public sealed record MarketBookDto(
    string AssetId,
    string? Variant,
    IReadOnlyList<MarketLevelDto> Asks,
    IReadOnlyList<MarketLevelDto> Bids,
    long Version);

/// <summary>盘口单一价格档位明细 DTO</summary>
/// <param name="Price">档位价格</param>
/// <param name="Quantity">该价格累计数量</param>
/// <param name="OrderCount">该价格订单数</param>
public sealed record MarketLevelDto(double Price, double Quantity, int OrderCount);

/// <summary>坊市变体盘口一阶价摘要 DTO（GET /api/v1/market/variants 返回项）</summary>
/// <param name="Variant">资产变体；null 表示基础（无强化）簿</param>
/// <param name="BestAsk">当前最低挂售价（卖一档）；无卖单为 null</param>
/// <param name="BestBid">当前最高收购价（买一档）；无买单为 null</param>
public sealed record MarketVariantSummaryDto(string? Variant, double? BestAsk, double? BestBid);

/// <summary>拍品只投影视者与本拍品的关系。缺省当前价表示尚未有人出价，首口可用整包起拍价。</summary>
public sealed record AuctionLotDto(
    Guid LotId,
    string AssetId,
    string Variant,
    double Quantity,
    double StartingPrice,
    string Status,
    DateTimeOffset EndsAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? CurrentPrice,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool IsSeller,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool IsLeading);

/// <summary>坊市单品种行情统计 DTO（GET /api/v1/market/stats 返回项；悬浮行情卡数据源）</summary>
/// <param name="AssetId">资产配置 ID</param>
/// <param name="Variant">资产变体；null 表示基础（无强化）簿</param>
/// <param name="BestAskPrice">当前最低挂售价；无活动卖单为 null</param>
/// <param name="AskQuantity">当前活动卖单剩余总量</param>
/// <param name="BestBidPrice">当前最高收购价；无活动买单为 null</param>
/// <param name="BidQuantity">当前活动买单剩余总量</param>
/// <param name="DayVolume">当日（UTC 自然日）成交数量</param>
/// <param name="WeekVolume">当周（UTC 周一为界）成交数量</param>
/// <param name="ReferencePrice">市场参考价格（最近 10 次成交单价的单值滑动平均；无成交记录为 null）</param>
public sealed record MarketItemStatsDto(
    string AssetId,
    string? Variant,
    double? BestAskPrice,
    double AskQuantity,
    double? BestBidPrice,
    double BidQuantity,
    double DayVolume,
    double WeekVolume,
    double? ReferencePrice = null);

/// <summary>调度冷挂机计算节点进行确定性离线补算请求 DTO</summary>
/// <param name="JobId">任务唯一标识</param>
/// <param name="PlayerId">玩家唯一标识</param>
/// <param name="From">补算起始时间</param>
/// <param name="To">补算结束时间</param>
/// <param name="StatePayloadBase64">Base64 编码的玩家状态负载</param>
/// <param name="GameDataFingerprint">游戏数据指纹</param>
public sealed record ComputeAdvanceRequestDto(
    string JobId,
    string PlayerId,
    DateTimeOffset From,
    DateTimeOffset To,
    string StatePayloadBase64,
    string GameDataFingerprint);

/// <summary>计算节点补算完成响应 DTO</summary>
/// <param name="JobId">任务唯一标识</param>
/// <param name="Succeeded">补算是否成功</param>
/// <param name="PlayerId">玩家唯一标识</param>
/// <param name="From">补算起始时间</param>
/// <param name="To">补算结束时间</param>
/// <param name="StatePayloadBase64">Base64 编码的新状态负载</param>
/// <param name="AssetDeltas">补算产生的资产变动列表</param>
/// <param name="Events">补算期间触发的事件列表</param>
/// <param name="ErrorCode">错误码，仅在失败时有值</param>
/// <param name="ErrorMessage">可读错误消息，仅在失败时有值</param>
public sealed record ComputeAdvanceResponseDto(
    string JobId,
    bool Succeeded,
    string PlayerId,
    DateTimeOffset From,
    DateTimeOffset To,
    string StatePayloadBase64,
    IReadOnlyList<AssetDeltaDto> AssetDeltas,
    IReadOnlyList<string> Events,
    string? ErrorCode = null,
    string? ErrorMessage = null);

/// <summary>通用协议级错误信息 DTO</summary>
/// <param name="Code">错误代码</param>
/// <param name="Message">可读错误消息</param>
/// <param name="RequestId">关联请求标识，可选</param>
public sealed record ErrorDto(string Code, string Message, string? RequestId = null);

/// <summary>同一日志流内逐行传输的字段，按此接口序列化可直接复用原事件对象。</summary>
internal interface ILogEventBody
{
    long Sequence { get; }
    long TimestampUnixMilliseconds { get; }
    string Template { get; }
    int Count { get; }
    string Channel { get; }
}

/// <summary>战报/系统日志事件；template 采用前端引用语法 {{kind:id|label|extra}}，前端仅做解析渲染。Count 表示连续相同模板的合并次数。</summary>
/// <param name="Sequence">事件序列号</param>
/// <param name="TimestampUnixMilliseconds">事件时间戳（Unix 毫秒）</param>
/// <param name="Template">前端模板字符串</param>
/// <param name="Count">连续相同模板合并次数，默认为 1</param>
/// <param name="Channel">日志分组频道：`system`（系统）或 `combat`（战斗），缺省 `system`</param>
/// <param name="StreamId">内存日志流标识；玩家缓冲重建或进程重启后更换，真实宿主始终填充</param>
public sealed record LogEventDto(long Sequence, long TimestampUnixMilliseconds, string Template, int Count = 1, string Channel = "system", string? StreamId = null) : ILogEventBody;

/// <summary>日志事件批次载荷。同流标识只在批头发送一次，混合流逐行标识，sequence 在同一 streamId 内单调递增。</summary>
/// <param name="Events">日志事件列表</param>
[JsonConverter(typeof(LogBatchJsonConverter))]
public sealed record LogBatchDto(IReadOnlyList<LogEventDto> Events);

internal sealed class LogBatchJsonConverter : JsonConverter<LogBatchDto>
{
    private readonly record struct Payload<T>(string? StreamId, IReadOnlyList<T> Events);
    private readonly record struct Incoming(string? StreamId, LogEventDto[] Events);

    public override void Write(Utf8JsonWriter writer, LogBatchDto value, JsonSerializerOptions options)
    {
        var rows = value.Events;
        var stream = rows.Count == 0 ? null : rows[0].StreamId;
        for (var i = 1; stream is not null && i < rows.Count; i++)
            if (rows[i].StreamId != stream) stream = null;
        if (stream is not null)
            JsonSerializer.Serialize(writer, new Payload<ILogEventBody>(stream, rows), options);
        else
            JsonSerializer.Serialize(writer, new Payload<LogEventDto>(null, rows), options);
    }

    public override LogBatchDto Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        var payload = JsonSerializer.Deserialize<Incoming>(ref reader, options);
        var rows = payload.Events ?? throw new JsonException("日志批次缺少事件列表。");
        for (var i = 0; i < rows.Length; i++)
        {
            var row = rows[i] ?? throw new JsonException("日志事件为空。");
            if (payload.StreamId is not { } stream) continue;
            if (row.StreamId is not null) throw new JsonException("日志流标识重复。");
            rows[i] = row with { StreamId = stream };
        }
        return new(rows);
    }
}

/// <summary>日志分组频道标识常量（前端日志面板 Tab 分流口径）。</summary>
public static class LogChannels
{
    /// <summary>系统分组：行动完成、抵达、离线补算、装备强化、斗法撮合与结算及各类低频系统通知。</summary>
    public const string System = "system";
    /// <summary>战斗分组：战斗过程事件（搜寻、遭遇、施放、攻击、胜负、复活）。</summary>
    public const string Combat = "combat";

    /// <summary>
    /// 按领域事件码解析所属日志分组：
    /// 1. `combat.` 前缀归战斗（<see cref="Combat"/>）；
    /// 2. `auto-use.` 前缀为高频消耗品自动化推进与耗尽事件，不输出至战报日志，返回 null；
    /// 3. `duel.staged.settled` 为斗法暂存物品到期批量入账，静默划入背包，不输出战报日志防刷屏，返回 null；
    /// 4. 其余低频关键领域事件（行动完成、抵达、强化、斗法等）归系统（<see cref="System"/>）。
    /// </summary>
    /// <param name="eventCode">领域模拟事件码。</param>
    /// <returns>日志分组频道标识；不输出日志时返回 null。</returns>
    public static string? FromEventCode(string eventCode)
    {
        if (eventCode.StartsWith("combat.", StringComparison.Ordinal))
            return Combat;
        if (eventCode.StartsWith("auto-use.", StringComparison.Ordinal))
            return null;
        if (eventCode == "duel.staged.settled")
            return null;
        return System;
    }
}

/// <summary>传音频道标识常量（协议与前端共享口径）。</summary>
public static class ChatChannels
{
    /// <summary>世界频道（全服在线修士）</summary>
    public const string World = "world";
    /// <summary>附近频道（同一地图节点在线修士）</summary>
    public const string Nearby = "nearby";
    /// <summary>好友私聊频道（双向好友 1:1）</summary>
    public const string Friend = "friend";
    /// <summary>队伍频道（队伍全体成员）</summary>
    public const string Party = "party";
    /// <summary>宗门频道（当前宗门成员）</summary>
    public const string Sect = "sect";

    /// <summary>判定是否为当前可收发的频道标识。</summary>
    /// <param name="channel">频道标识。</param>
    /// <returns>可收发返回 true；未知值返回 false。</returns>
    public static bool IsSupported(string? channel) =>
        channel is World or Nearby or Friend or Party or Sect;
}

/// <summary>客户端传音发言请求。</summary>
/// <param name="RequestId">请求唯一标识，服务端回执配对与幂等去重键</param>
/// <param name="Channel">目标频道标识（见 <see cref="ChatChannels"/>）</param>
/// <param name="Body">消息正文（去除首尾空白后 1~200 字符）</param>
/// <param name="TargetPlayerId">好友频道必填的私聊对象玩家 ID；其余频道忽略</param>
/// <param name="QuoteMessageId">同一会话中被引用的消息 ID；普通发言为空</param>
public sealed record ChatSendDto(string RequestId, string Channel, string Body, string? TargetPlayerId = null, string? QuoteMessageId = null);

/// <summary>原始消息的不可变引用快照，不嵌套引用或卡片。</summary>
public sealed record ChatQuoteDto(string MessageId, string SenderName, string Body);

/// <summary>设置本人是否点赞；只有好友频道使用 TargetPlayerId。</summary>
public sealed record ChatLikeSetDto(string Channel, string MessageId, [property: JsonRequired] bool Liked, string? TargetPlayerId = null);

/// <summary>单条消息点赞状态更新；LikeVersion 按消息递增。</summary>
public sealed record ChatLikeChangedDto(string Channel, string ScopeKey, string MessageId, string ActorId, bool Liked, double LikeCount, long LikeVersion);

/// <summary>传音消息内嵌的队伍卡片快照；队伍解散后缺席（party_ref 置空）。</summary>
/// <param name="PartyId">队伍唯一标识（点击加入的凭据）</param>
/// <param name="Name">队伍名称</param>
/// <param name="ActivityKind">目标类型（见 <see cref="PartyActivityKinds"/>）</param>
/// <param name="NodeId">目标节点 ID；空串表示不限</param>
/// <param name="MinValuation">加入身家门槛；0 表示不设门槛</param>
/// <param name="MemberCount">发布时刻的队伍人数</param>
public sealed record PartyLinkDto(
    string PartyId,
    string Name,
    string ActivityKind,
    string NodeId,
    double MinValuation,
    int MemberCount);

/// <summary>单条传音消息。</summary>
/// <param name="MessageId">消息唯一标识</param>
/// <param name="Channel">频道标识</param>
/// <param name="ScopeKey">频道作用域键（世界为空串、附近为节点 ID、好友为双方 ID 升序拼接、队伍为队伍 ID）</param>
/// <param name="SenderId">发送者玩家 ID</param>
/// <param name="SenderName">发送者道号</param>
/// <param name="Body">消息正文</param>
/// <param name="SentAtUnixMilliseconds">发送时刻（Unix 毫秒）</param>
/// <param name="PartyLink">内嵌队伍卡片；无链接时为 null</param>
/// <param name="SenderRealmLevel">发送者境界等级（默认 1：凡俗）</param>
/// <param name="Quote">被引用消息的原始快照；未引用时为空</param>
/// <param name="LikeCount">当前点赞总数</param>
/// <param name="LikedByMe">接收者本人是否点赞</param>
/// <param name="LikeVersion">消息点赞状态版本</param>
/// <param name="SenderTopRank">发送者当前在全服个人排行榜（除宗门榜外 11 榜）Top 50 中的最高名次徽标；未上榜或尚未物化时为 null</param>
public sealed record ChatMessageDto(
    string MessageId,
    string Channel,
    string ScopeKey,
    string SenderId,
    string SenderName,
    string Body,
    long SentAtUnixMilliseconds,
    PartyLinkDto? PartyLink = null,
    int SenderRealmLevel = 1,
    ChatQuoteDto? Quote = null,
    double LikeCount = 0,
    bool LikedByMe = false,
    long LikeVersion = 0,
    GuideRankBadgeDto? SenderTopRank = null);

/// <summary>频道历史回放载荷：某作用域最近 100 条传音，按时间正序。</summary>
/// <param name="Channel">频道标识</param>
/// <param name="ScopeKey">频道作用域键</param>
/// <param name="TargetPlayerId">好友频道的私聊对象玩家 ID；其余频道为 null</param>
/// <param name="Messages">最近消息列表</param>
public sealed record ChatHistoryDto(string Channel, string ScopeKey, string? TargetPlayerId, IReadOnlyList<ChatMessageDto> Messages);

/// <summary>客户端频道历史回放请求。</summary>
/// <param name="Channel">目标频道标识</param>
/// <param name="TargetPlayerId">好友频道必填的私聊对象玩家 ID</param>
public sealed record ChatHistoryRequestDto(string Channel, string? TargetPlayerId = null);

/// <summary>队伍目标类型标识常量（招募标签口径，不参与行动/战斗结算）。</summary>
public static class PartyActivityKinds
{
    /// <summary>不限目标</summary>
    public const string Any = "any";
    /// <summary>讨伐战斗</summary>
    public const string Combat = "combat";
    /// <summary>历练采集</summary>
    public const string Exploration = "exploration";
    /// <summary>吐纳修炼</summary>
    public const string Cultivation = "cultivation";
    /// <summary>炼丹</summary>
    public const string Alchemy = "alchemy";
    /// <summary>炼器</summary>
    public const string Forging = "forging";
    /// <summary>符箓</summary>
    public const string Talisman = "talisman";
    /// <summary>阵法</summary>
    public const string Formation = "formation";
    /// <summary>强化</summary>
    public const string Enhancement = "enhancement";
    /// <summary>秘境副本</summary>
    public const string Dungeon = "dungeon";

    /// <summary>判定是否为受支持的目标类型。</summary>
    /// <param name="kind">目标类型标识。</param>
    /// <returns>受支持返回 true。</returns>
    public static bool IsSupported(string? kind) => kind is
        Any or Combat or Exploration or Cultivation or
        Alchemy or Forging or Talisman or Formation or Enhancement or Dungeon;
}

/// <summary>社交指令动作标识常量。</summary>
public static class SocialActions
{
    /// <summary>发起好友申请</summary>
    public const string FriendRequest = "friend.request";
    /// <summary>接受收到的好友申请</summary>
    public const string FriendAccept = "friend.accept";
    /// <summary>拒绝收到的好友申请</summary>
    public const string FriendReject = "friend.reject";
    /// <summary>解除好友关系</summary>
    public const string FriendRemove = "friend.remove";
    /// <summary>邀请入队（未组队时自建队伍并任队长）</summary>
    public const string PartyInvite = "party.invite";
    /// <summary>接受队伍邀请</summary>
    public const string PartyAccept = "party.accept";
    /// <summary>拒绝队伍邀请</summary>
    public const string PartyDecline = "party.decline";
    /// <summary>离开当前队伍（队长离开按加入序移交最早成员）</summary>
    public const string PartyLeave = "party.leave";
    /// <summary>创建队伍并任队长（Party 载荷必填）</summary>
    public const string PartyCreate = "party.create";
    /// <summary>更新队伍档案补丁（队长）</summary>
    public const string PartyUpdate = "party.update";
    /// <summary>解散队伍（队长）</summary>
    public const string PartyDisband = "party.disband";
    /// <summary>移出成员（队长；TargetPlayerId 必填）</summary>
    public const string PartyKick = "party.kick";
    /// <summary>按队伍 ID 加入（大厅公开队伍与聊天链接共用；PartyId 必填）</summary>
    public const string PartyJoin = "party.join";
    /// <summary>登记/更新匹配条件并尝试自动并入公开队伍</summary>
    public const string PartyMatchSet = "party.match.set";
    /// <summary>撤下匹配登记</summary>
    public const string PartyMatchClear = "party.match.clear";
    /// <summary>把当前队伍卡片发布到指定传音频道（Channel 必填，好友频道附带 TargetPlayerId）</summary>
    public const string PartyShare = "party.share";
    /// <summary>组队讨伐就绪（成员本人；总纲 §21.13，全员就绪且满槽位于目标节点时自动开战）</summary>
    public const string PartyReady = "party.ready";
    /// <summary>取消组队讨伐就绪（成员本人；会话进行中触发散场）</summary>
    public const string PartyUnready = "party.unready";
    /// <summary>调整开启槽位（队长；Party 载荷内 openSlots 必填，2~5 且不得低于当前人数）</summary>
    public const string PartySlots = "party.slots";
    /// <summary>切换秘境助战模式（成员本人；AssistMode 必填；助战免耗体力且无收益）</summary>
    public const string PartyAssist = "party.assist";
    /// <summary>加入指定阶位的斗地主全局匹配队列（DouDiZhuTier 必填 1~8）。</summary>
    public const string DouDiZhuMatchJoin = "doudizhu.match.join";
    /// <summary>取消本人当前的斗地主全局匹配登记。</summary>
    public const string DouDiZhuMatchCancel = "doudizhu.match.cancel";
    /// <summary>离开并关闭本人已结束的斗地主赛后牌桌视图。</summary>
    public const string DouDiZhuLeave = "doudizhu.leave";
    /// <summary>叫地主或抢地主。</summary>
    public const string DouDiZhuBid = "doudizhu.bid";
    /// <summary>出牌。</summary>
    public const string DouDiZhuPlay = "doudizhu.play";
    /// <summary>不出。</summary>
    public const string DouDiZhuPass = "doudizhu.pass";
    /// <summary>成员本人主动开启斗地主托管。</summary>
    public const string DouDiZhuHost = "doudizhu.host";
    /// <summary>成员本人关闭斗地主托管。</summary>
    public const string DouDiZhuUnhost = "doudizhu.unhost";
    /// <summary>向同桌发送固定道具或快捷话语。</summary>
    public const string DouDiZhuInteract = "doudizhu.interact";

    /// <summary>判定是否为受支持的社交动作。</summary>
    /// <param name="action">动作标识。</param>
    /// <returns>受支持返回 true。</returns>
    public static bool IsSupported(string? action) => action is
        FriendRequest or FriendAccept or FriendReject or FriendRemove or
        PartyInvite or PartyAccept or PartyDecline or PartyLeave or
        PartyCreate or PartyUpdate or PartyDisband or PartyKick or PartyJoin or
        PartyMatchSet or PartyMatchClear or PartyShare or
        PartyReady or PartyUnready or PartySlots or PartyAssist or DouDiZhuMatchJoin or DouDiZhuMatchCancel
        or DouDiZhuLeave or DouDiZhuBid or DouDiZhuPlay or DouDiZhuPass or DouDiZhuHost or DouDiZhuUnhost or DouDiZhuInteract;
}

/// <summary>队伍档案补丁载荷：party.create 时 name/activityKind/nodeId/minValuation/isPublic 语义齐全，party.update 仅应用非空字段。</summary>
/// <param name="Name">队伍名称（1~32 字符；创建时空值由服务端生成「{队长道号}的小队」）</param>
/// <param name="ActivityKind">目标类型（见 <see cref="PartyActivityKinds"/>）</param>
/// <param name="NodeId">目标节点 ID；空串表示不限</param>
/// <param name="MinValuation">身家门槛；0 表示不设门槛</param>
/// <param name="IsPublic">是否进入组队大厅（false 只能经邀请或聊天队伍链接进入）</param>
/// <param name="PvpEnabled">队伍斗法开关（总纲 §7.10.4）：整队作为一个匹配单位参与 PVP 撮合；
/// 仅 activityKind='combat' 可为 true、仅队长经 <c>party.update</c> 修改，会话存续期间修改触发散场重建</param>
/// <param name="OpenSlots">开启槽位（2~5，总纲 §21.13）；仅 <c>party.slots</c> 消费，create/update/match.set 忽略</param>
/// <param name="Difficulty">讨伐/秘境难度等级（野外 0~5，秘境 0~11）</param>
/// <param name="DungeonId">秘境配置 ID（仅 activityKind='dungeon' 有效）</param>
/// <param name="DungeonRepeatCount">秘境连刷次数（-1 表示刷至付费成员体力耗尽，1~99 表示指定把数）</param>
public sealed record PartyProfileDto(
    string? Name = null,
    string? ActivityKind = null,
    string? NodeId = null,
    double? MinValuation = null,
    bool? IsPublic = null,
    bool? PvpEnabled = null,
    int? OpenSlots = null,
    int? Difficulty = null,
    string? DungeonId = null,
    int? DungeonRepeatCount = null);

/// <summary>客户端社交指令请求。</summary>
/// <param name="RequestId">请求唯一标识，服务端回执配对键</param>
/// <param name="Action">动作标识（见 <see cref="SocialActions"/>）</param>
/// <param name="TargetPlayerId">目标玩家 ID；好友申请/解除、队伍邀请/移出必填；接受/拒绝好友申请时为目标好友；接受/拒绝队伍邀请忽略该字段</param>
/// <param name="TargetName">目标道号；仅在 <c>friend.request</c> 且未提供 TargetPlayerId 时用于检索目标</param>
/// <param name="PartyId">目标队伍 ID；仅 <c>party.join</c> 使用</param>
/// <param name="Channel">目标传音频道；仅 <c>party.share</c> 使用</param>
/// <param name="Party">队伍档案补丁；<c>party.create</c>/<c>party.update</c>/<c>party.match.set</c>/<c>party.slots</c> 使用</param>
/// <param name="AssistMode">秘境助战模式开关；仅 <c>party.assist</c> 使用</param>
/// <param name="DouDiZhuTier">斗地主匹配阶位（1~8）；仅 <c>doudizhu.match.join</c> 使用</param>
/// <param name="PresetId">本人选择的配装预设 ID；仅 <c>party.ready</c> 使用</param>
/// <param name="BossPresetId">本人在讨伐就绪时选择的妖王轮次预设 ID；缺省沿用普通装配</param>
/// <param name="DuelPresetId">本人在开启斗法的讨伐就绪时选择的斗法预设 ID；缺省沿用普通装配</param>
/// <param name="PreparationGeneration">本人收到的准备代次；仅 <c>party.ready</c>/<c>party.unready</c> 使用</param>
public sealed record SocialActionDto(
    string RequestId,
    string Action,
    string? TargetPlayerId = null,
    string? TargetName = null,
    string? PartyId = null,
    string? Channel = null,
    PartyProfileDto? Party = null,
    string? GameId = null,
    long? GameVersion = null,
    string? BidAction = null,
    IReadOnlyList<int>? Cards = null,
    string? Interaction = null,
    bool? AssistMode = null,
    int? DouDiZhuTier = null,
    string? PresetId = null,
    string? BossPresetId = null,
    string? DuelPresetId = null,
    string? PreparationGeneration = null,
    bool BringYuanshen = false);

/// <summary>好友条目。</summary>
/// <param name="PlayerId">好友玩家 ID</param>
/// <param name="DisplayName">好友道号</param>
/// <param name="Online">是否实时在线（含断线宽限）</param>
/// <param name="PresenceStatus">三态存在感：<c>online</c>在线、<c>idle</c>挂机、<c>offline</c>离线</param>
/// <param name="OfflineSinceUnixMilliseconds">真实断线锚点（Unix 毫秒）；未知或非在线外的有效锚点缺失时为 null</param>
/// <param name="OfflineIdleDeadlineUnixMilliseconds">离线挂机截止时刻（Unix 毫秒）；前端仅用于到期视觉翻转，不硬编码上限</param>
public sealed record FriendDto(
    string PlayerId,
    string DisplayName,
    bool Online,
    string PresenceStatus = PlayerPresenceStates.Offline,
    long? OfflineSinceUnixMilliseconds = null,
    long? OfflineIdleDeadlineUnixMilliseconds = null);

/// <summary>好友申请条目。</summary>
/// <param name="RequestId">申请唯一标识（用于接受/拒绝）</param>
/// <param name="PlayerId">对端玩家 ID</param>
/// <param name="DisplayName">对端道号</param>
/// <param name="CreatedAtUnixMilliseconds">申请时刻（Unix 毫秒）</param>
public sealed record FriendRequestDto(string RequestId, string PlayerId, string DisplayName, long CreatedAtUnixMilliseconds);
/// <summary>道行（原身家）构成细分：境界根基、战斗装备、携带功法、携带特质（Tools 仅作旧口径兼容保留）。</summary>
/// <param name="Equipment">战斗装备折算（已穿戴非 tool-* 装备等级 × (1 + 强化等级 × 5%)）</param>
/// <param name="Abilities">携带功法等级合计（AbilitySlots 非空 ability.* 槽位等级之和）</param>
/// <param name="Tools">生活技艺工具估值（旧身家口径兼容保留，道行口径恒为 0）</param>
/// <param name="RealmAndGenji">境界与根基（境界等级 × 2 + 根基 × 1.5）</param>
/// <param name="Traits">携带特质折算（已激活特质消耗点数 × (1 + 对应特质等级 × 5%)）</param>
public sealed record ValuationBreakdownDto(
    double Equipment = 0,
    double Abilities = 0,
    double Tools = 0,
    double RealmAndGenji = 0,
    double Traits = 0);


/// <summary>队伍成员条目。</summary>
/// <param name="PlayerId">成员玩家 ID</param>
/// <param name="DisplayName">成员道号</param>
/// <param name="Online">是否在线</param>
/// <param name="Valuation">成员身家（服务端估值口径，非战斗属性）</param>
/// <param name="Ready">组队讨伐就绪标记（总纲 §21.13）</param>
/// <param name="RealmLevel">成员境界等级</param>
/// <param name="LevelMalus">成员受到的队伍等级惩罚比率（0~0.9）</param>
public sealed record PartyMemberDto(
    string PlayerId,
    string DisplayName,
    bool Online,
    double Valuation,
    bool Ready,
    int RealmLevel = 1,
    double LevelMalus = 0,
    string Avatar = "player",
    ValuationBreakdownDto? ValuationBreakdown = null,
    bool AssistMode = false,
    int TiliCurrent = 0,
    int TiliMax = 1680,
    string PresenceStatus = PlayerPresenceStates.Offline,
    long? OfflineSinceUnixMilliseconds = null,
    long? OfflineIdleDeadlineUnixMilliseconds = null,
    string? PreparationGeneration = null,
    bool BringYuanshen = false);

/// <summary>斗地主牌桌座位玩家信息投影。</summary>
/// <param name="PlayerId">玩家唯一标识</param>
/// <param name="DisplayName">道号（含宗门前缀）</param>
/// <param name="Avatar">角色立绘标识</param>
/// <param name="SpiritStones">当前可用灵石余额</param>
public sealed record DouDiZhuSeatDto(
    string PlayerId,
    string DisplayName,
    string Avatar = "player",
    double SpiritStones = 0);

/// <summary>斗地主牌桌中一手公开出牌/过牌记录。</summary>
public sealed record DouDiZhuPlayDto(int Seat, IReadOnlyList<int> Cards, bool IsPass, long Version);

/// <summary>斗地主的公开叫抢记录。</summary>
public sealed record DouDiZhuBidDto(int Seat, string Action, long Version);

/// <summary>短暂同桌互动，不修改权威牌局版本或资产。</summary>
public sealed record DouDiZhuInteractionDto(string Id, string GameId, string SenderId, string TargetId,
    string Kind, long CreatedAtUnixMilliseconds);

/// <summary>面向单名座位玩家投影的斗地主牌局状态；Hand 与 BottomCards 按观者权限裁剪。</summary>
public sealed record DouDiZhuGameDto(
    string GameId,
    int Tier,
    IReadOnlyList<string> PlayerIds,
    double BaseStake,
    string Phase,
    int CurrentSeat,
    IReadOnlyList<int> Hand,
    IReadOnlyList<int> HandsRemaining,
    IReadOnlyList<int> BottomCards,
    int? LandlordSeat,
    int RobCount,
    int BombCount,
    IReadOnlyList<int> CurrentTrickCards,
    int? LastPlayedSeat,
    int ConsecutivePasses,
    IReadOnlyList<DouDiZhuPlayDto> History,
    long Version,
    int? WinnerSeat,
    bool? LandlordWon,
    bool Spring,
    int FinalMultiplier,
    IReadOnlyList<double> SettlementDeltas,
    long TurnDeadlineAtUnixMilliseconds,
    IReadOnlyList<bool> HostedSeats,
    int DealNumber = 0,
    long DealStartedAtUnixMilliseconds = 0,
    long ActionAvailableAtUnixMilliseconds = 0,
    long? LandlordConfirmedAtUnixMilliseconds = null,
    IReadOnlyList<int>? DealHand = null,
    IReadOnlyList<DouDiZhuBidDto>? Bids = null,
    long ServerNowUnixMilliseconds = 0,
    IReadOnlyList<DouDiZhuSeatDto>? Seats = null);

/// <summary>组队讨伐活跃会话（总纲 §21.13：会话持有唯一权威战斗状态，成员读取个人结算投影）。</summary>
/// <param name="SessionId">会话唯一标识</param>
/// <param name="EncounterId">钉死的遭遇 ID（会话权威输入）</param>
/// <param name="NodeId">讨伐节点 ID</param>
/// <param name="MemberIds">冻结成员名册（玩家 ID 字符串，下标即 spec 内成员序）</param>
/// <param name="StartedAtUnixMilliseconds">开战时刻（Unix 毫秒）</param>
public sealed record PartySessionDto(
    string SessionId,
    string EncounterId,
    string NodeId,
    IReadOnlyList<string> MemberIds,
    long StartedAtUnixMilliseconds,
    string? DungeonId = null);

/// <summary>队伍状态。</summary>
/// <param name="PartyId">队伍唯一标识</param>
/// <param name="LeaderId">队长玩家 ID</param>
/// <param name="Name">队伍名称</param>
/// <param name="ActivityKind">目标类型（见 <see cref="PartyActivityKinds"/>）</param>
/// <param name="NodeId">目标节点 ID；空串表示不限</param>
/// <param name="MinValuation">身家门槛；0 表示不设门槛</param>
/// <param name="IsPublic">是否进入组队大厅</param>
/// <param name="PvpEnabled">队伍斗法开关（总纲 §7.10.4）：仅讨伐目标可为 true、仅队长可改、队员只读</param>
/// <param name="Members">成员列表（含队长）</param>
/// <param name="OpenSlots">开启槽位（2~5，总纲 §21.13）；成员数达到槽位且全员就绪位于目标节点时自动开战</param>
/// <param name="ActiveSession">进行中的组队讨伐会话；无会话为 null（散场即随下次状态推送消失）</param>
/// <param name="Difficulty">队伍设定的讨伐/秘境难度等级（野外 0~5，秘境 0~11）</param>
/// <param name="DungeonId">秘境配置 ID（仅 activityKind='dungeon' 有效）</param>
/// <param name="DungeonRepeatCount">秘境连刷次数（-1 表示刷至耗尽，1~99 表示指定把数）</param>
public sealed record PartyDto(
    string PartyId,
    string LeaderId,
    string Name,
    string ActivityKind,
    string NodeId,
    double MinValuation,
    bool IsPublic,
    bool PvpEnabled,
    IReadOnlyList<PartyMemberDto> Members,
    int OpenSlots,
    PartySessionDto? ActiveSession = null,
    int Difficulty = 0,
    string DungeonId = "",
    int DungeonRepeatCount = 1);

/// <summary>同节点在线修士条目。</summary>
/// <param name="PlayerId">修士玩家 ID</param>
/// <param name="DisplayName">修士道号</param>
/// <param name="RealmLevel">境界等级</param>
/// <param name="Valuation">身家估值</param>
public sealed record NearbyPlayerDto(string PlayerId, string DisplayName, int RealmLevel = 1, double Valuation = 0, string Avatar = "player", ValuationBreakdownDto? ValuationBreakdown = null);

/// <summary>待处理的队伍邀请条目。</summary>
/// <param name="PartyId">邀请方队伍标识</param>
/// <param name="InviterId">邀请人玩家 ID</param>
/// <param name="InviterName">邀请人道号</param>
/// <param name="PartyName">邀请方队伍名称</param>
public sealed record PartyInvitationDto(string PartyId, string InviterId, string InviterName, string? PartyName = null);

/// <summary>本人「匹配中」散人登记。</summary>
/// <param name="ActivityKind">目标类型（见 <see cref="PartyActivityKinds"/>）</param>
/// <param name="NodeId">目标节点 ID；空串表示不限</param>
/// <param name="MinValuation">期望队友的最低身家；0 表示不设要求</param>
/// <param name="CreatedAtUnixMilliseconds">登记时刻（Unix 毫秒）</param>
public sealed record PartySeekerDto(string ActivityKind, string NodeId, double MinValuation, long CreatedAtUnixMilliseconds, ValuationBreakdownDto? ValuationBreakdown = null);

/// <summary>社交状态下发载荷；RequestId 非空表示对某条 <see cref="SocialActionDto"/> 的回执，为空表示服务端主动推送。</summary>
/// <param name="RequestId">关联的社交指令请求 ID，主动推送时为 null</param>
/// <param name="Friends">好友列表</param>
/// <param name="IncomingRequests">收到的好友申请</param>
/// <param name="OutgoingRequests">发出的好友申请</param>
/// <param name="Party">所在队伍；未组队时为 null</param>
/// <param name="PartyInvitation">待处理的队伍邀请；无邀请时为 null</param>
/// <param name="NearbyPlayers">同节点在线修士（含自己）</param>
/// <param name="Seeking">本人匹配中登记；未登记为 null</param>
/// <param name="DouDiZhuInteractions">当前牌桌短暂互动广播</param>
/// <param name="DouDiZhuGame">当前活跃或待本人关闭的斗地主牌局投影</param>
/// <param name="DouDiZhuMatchingTier">本人正在排队匹配的斗地主阶位（1~8）；未匹配为 null</param>
/// <param name="DouDiZhuQueueCounts">八阶（1~8）当前匹配人数列表（长度 8）</param>
public sealed record SocialStateDto(
    string? RequestId,
    IReadOnlyList<FriendDto> Friends,
    IReadOnlyList<FriendRequestDto> IncomingRequests,
    IReadOnlyList<FriendRequestDto> OutgoingRequests,
    PartyDto? Party,
    PartyInvitationDto? PartyInvitation,
    IReadOnlyList<NearbyPlayerDto> NearbyPlayers,
    PartySeekerDto? Seeking = null,
    IReadOnlyList<DouDiZhuInteractionDto>? DouDiZhuInteractions = null,
    DouDiZhuGameDto? DouDiZhuGame = null,
    int? DouDiZhuMatchingTier = null,
    IReadOnlyList<int>? DouDiZhuQueueCounts = null);

/// <summary>从基线的 Start 起删除 RemoveCount 行并插入 Items。同一列表的所有区间按原下标升序排列，不重叠。</summary>
public sealed record SocialListPatchDto<T>(int Start, int RemoveCount, IReadOnlyList<T> Items);

/// <summary>纯存在感刷新，缺省的列表沿用基线。BaseSequence 指上次社交帧的信封序号，重连后从完整社交视图重新开始。</summary>
public sealed record SocialPresenceDeltaDto(
    long BaseSequence,
    IReadOnlyList<SocialListPatchDto<NearbyPlayerDto>>? NearbyPlayers,
    IReadOnlyList<SocialListPatchDto<FriendDto>>? Friends,
    IReadOnlyList<SocialListPatchDto<PartyMemberDto>>? PartyMembers);

/// <summary>组队大厅筛选请求。</summary>
/// <param name="RequestId">请求唯一标识，回执配对键</param>
/// <param name="ActivityKind">目标类型筛选；空/缺省表示不限</param>
/// <param name="NodeId">目标节点筛选；空/缺省表示不限</param>
/// <param name="MinValuation">身家下限筛选：队伍按成员最低身家、散人按本人身家过滤；空/0 表示不限</param>
public sealed record PartyLobbyRequestDto(string RequestId, string? ActivityKind = null, string? NodeId = null, double? MinValuation = null);

/// <summary>大厅公开队伍的成员预览条目。</summary>
/// <param name="PlayerId">成员玩家 ID</param>
/// <param name="DisplayName">成员道号</param>
/// <param name="Online">是否在线</param>
/// <param name="Valuation">成员身家</param>
public sealed record PartyLobbyMemberDto(
    string PlayerId,
    string DisplayName,
    bool Online,
    double Valuation,
    ValuationBreakdownDto? ValuationBreakdown = null,
    string PresenceStatus = PlayerPresenceStates.Offline,
    long? OfflineSinceUnixMilliseconds = null,
    long? OfflineIdleDeadlineUnixMilliseconds = null,
    bool BringYuanshen = false);

/// <summary>大厅公开队伍条目。</summary>
/// <param name="PartyId">队伍唯一标识（加入凭据）</param>
/// <param name="Name">队伍名称</param>
/// <param name="ActivityKind">目标类型（见 <see cref="PartyActivityKinds"/>）</param>
/// <param name="NodeId">目标节点 ID；空串表示不限</param>
/// <param name="LeaderId">队长玩家 ID</param>
/// <param name="LeaderName">队长道号</param>
/// <param name="MinValuation">身家门槛</param>
/// <param name="CreatedAtUnixMilliseconds">创建时刻（Unix 毫秒）</param>
/// <param name="Members">成员预览（含队长）</param>
/// <param name="OpenSlots">剩余空位</param>
public sealed record PartyLobbyEntryDto(
    string PartyId,
    string Name,
    string ActivityKind,
    string NodeId,
    string LeaderId,
    string LeaderName,
    double MinValuation,
    long CreatedAtUnixMilliseconds,
    IReadOnlyList<PartyLobbyMemberDto> Members,
    int OpenSlots = 3,
    string DungeonId = "",
    int Difficulty = 0);

/// <summary>大厅「匹配中」散人条目。</summary>
/// <param name="PlayerId">散人玩家 ID</param>
/// <param name="DisplayName">散人道号</param>
/// <param name="Online">是否在线</param>
/// <param name="Valuation">散人身家</param>
/// <param name="ActivityKind">目标类型</param>
/// <param name="NodeId">目标节点 ID；空串表示不限</param>
/// <param name="MinValuation">期望队友的最低身家</param>
/// <param name="CreatedAtUnixMilliseconds">登记时刻（Unix 毫秒）</param>
public sealed record PartyLobbySeekerDto(
    string PlayerId,
    string DisplayName,
    bool Online,
    double Valuation,
    string ActivityKind,
    string NodeId,
    double MinValuation,
    long CreatedAtUnixMilliseconds,
    ValuationBreakdownDto? ValuationBreakdown = null,
    string PresenceStatus = PlayerPresenceStates.Offline,
    long? OfflineSinceUnixMilliseconds = null,
    long? OfflineIdleDeadlineUnixMilliseconds = null);

/// <summary>组队大厅下发载荷。</summary>
/// <param name="RequestId">关联的 <see cref="PartyLobbyRequestDto"/> 请求 ID</param>
/// <param name="MyValuation">请求者本人当前身家（供前端判定加入可行性）</param>
/// <param name="Parties">公开队伍列表（按创建时间倒序，至多 50 条）</param>
/// <param name="Seekers">匹配中散人列表（按登记时间倒序，至多 50 条）</param>
public sealed record PartyLobbyDto(
    string RequestId,
    double MyValuation,
    IReadOnlyList<PartyLobbyEntryDto> Parties,
    IReadOnlyList<PartyLobbySeekerDto> Seekers,
    ValuationBreakdownDto? MyValuationBreakdown = null);

/// <summary>单位详情观察目标（UnitInspect 火忘帧载荷）。</summary>
/// <param name="Side">观察侧：<c>enemy</c> 敌方 / <c>ally</c> 己方盟友；与 <paramref name="Index"/> 同为 null 时表示清除观察目标</param>
/// <param name="Index">该侧阵型下标：enemy 为 enemies[] 数组序，ally 为 allies 成员序 memberIndex（与前端 enemy:i / ally:i 一致）</param>
public sealed record UnitInspectDto(string? Side, int? Index);

/// <summary>角色信息卡请求载荷（总纲 §21.14）。</summary>
/// <param name="RequestId">请求唯一标识，与信封头 RequestId 一致，应答配对键</param>
/// <param name="PlayerId">目标玩家 ID（GUID 文本）；仅可查询本人或同队成员</param>
public sealed record PlayerCardRequestDto(string RequestId, string? PlayerId = null);

/// <summary>角色信息卡六维投影：与 loadout 分段 coreAttributes 协议形状一致（经验 + 服务端派生等级 + 根基点数）。</summary>
public sealed record PlayerCardCoreDto(
    double StaminaExp, double MeridiansExp, double AttackExp,
    double BoneExp, double AgilityExp, double ConsciousnessExp,
    double StaminaLevel, double MeridiansLevel, double AttackLevel,
    double BoneLevel, double AgilityLevel, double ConsciousnessLevel,
    double TotalLevel,
    int GenjiPoints = 0);

/// <summary>角色信息卡功法槽位（与 loadout 分段 abilitySlots 协议形状一致）。</summary>
/// <param name="AbilityId">功法 ID；null 为空槽</param>
/// <param name="Level">装配槽位参悟等级</param>
public sealed record PlayerCardAbilitySlotDto(string? AbilityId, double Level);

/// <summary>角色信息卡已穿戴装备（与 loadout 分段 equipment 协议形状一致；槽位语义由配表 slot 决定，含 tool-* 技艺工具）。</summary>
/// <param name="ItemId">装备配置 ID</param>
/// <param name="EnhancementLevel">强化等级</param>
public sealed record PlayerCardEquipmentDto(string ItemId, double EnhancementLevel);

/// <summary>名片仅公开战斗消耗品的配置，钱包和离线储备数量不属于配装信息。</summary>
/// <param name="SlotIndex">栏内槽位下标（0~2）</param>
/// <param name="ItemId">配置物品 ID；null 为空槽</param>
/// <param name="Enabled">是否启用自动使用</param>
/// <param name="Group">栏位分组：<c>potion</c> 药品栏 / <c>general</c> 通用栏</param>
public sealed record PlayerCardAutoUseSlotDto(int SlotIndex, string? ItemId, bool Enabled, string Group);

/// <summary>
/// 角色信息卡应答（总纲 §21.14）。
/// <paramref name="Error"/> 非空时其余字段为缺省值：<c>forbidden</c> 非同队成员、<c>not-found</c> 身份不存在。
/// </summary>
/// <param name="RequestId">关联的请求 ID</param>
/// <param name="PlayerId">目标玩家 ID（请求原样回传）</param>
/// <param name="Error">错误码；null 表示成功</param>
/// <param name="DisplayName">道号</param>
/// <param name="PlayerSeq">角色序号（identity.players.player_seq 注册自增编号）</param>
/// <param name="Online">是否在线</param>
/// <param name="RealmLevel">境界等级</param>
/// <param name="Experience">当前层修为进度</param>
/// <param name="ExperienceToNext">升至下一级所需修为（满级为 0）</param>
/// <param name="CombatExperience">战斗经验对抗池累计值</param>
/// <param name="Valuation">道行（原身家口径，内部协议键沿用 Valuation）</param>
/// <param name="CoreAttributes">六维经验与等级投影</param>
/// <param name="AbilitySlots">功法装配槽位</param>
/// <param name="LearnedAbilityIds">已学功法 ID 列表</param>
/// <param name="AbilityExperiences">功法经验表（abilityId → 累计经验）</param>
/// <param name="Equipment">已穿戴装备（战斗装备与技艺工具合并清单）</param>
/// <param name="AutoUseSlots">战斗栏域消耗品配置（丹药栏 + 通用栏）</param>
/// <param name="Attributes">战斗属性投影（含基础/特殊/流派属性；隐私受限时裁撤 traits）</param>
/// <param name="TechniqueLevels">生活技艺等级表</param>
/// <param name="ValuationBreakdown">道行构成明细</param>
/// <param name="CurrentReport">队友协同收益战报</param>
/// <param name="LoadoutHidden">当目标关闭非同队配装可见且查询方非本人/非同队/未付费解锁时为 true，配装字段已置空</param>
/// <param name="LoadoutInspectPrice">当 LoadoutHidden 为 true 且目标开启付费查阅（正整数灵石）时下发查阅价格；完全隐藏时为 null</param>
/// <param name="LoadoutUnlockedUntilUnixSeconds">当查询方通过当日付费查阅获得可见权时，下发北京时间当日结束零点的 Unix 秒时间戳</param>
public sealed record PlayerCardDto(
    string RequestId,
    string PlayerId,
    string? Error = null,
    string? DisplayName = null,
    string Avatar = "player",
    long PlayerSeq = 0,
    bool Online = false,
    int RealmLevel = 0,
    double Experience = 0,
    double ExperienceToNext = 0,
    double CombatExperience = 0,
    double Valuation = 0,
    PlayerCardCoreDto? CoreAttributes = null,
    IReadOnlyList<PlayerCardAbilitySlotDto>? AbilitySlots = null,
    IReadOnlyList<string>? LearnedAbilityIds = null,
    IReadOnlyDictionary<string, double>? AbilityExperiences = null,
    IReadOnlyList<PlayerCardEquipmentDto>? Equipment = null,
    IReadOnlyList<PlayerCardAutoUseSlotDto>? AutoUseSlots = null,
    object? Attributes = null,
    IReadOnlyDictionary<string, int>? TechniqueLevels = null,
    ValuationBreakdownDto? ValuationBreakdown = null,
    object? CurrentReport = null,
    bool LoadoutHidden = false,
    double? LoadoutInspectPrice = null,
    double? LoadoutUnlockedUntilUnixSeconds = null,
    string PresenceStatus = PlayerPresenceStates.Offline,
    long? OfflineSinceUnixMilliseconds = null,
    long? OfflineIdleDeadlineUnixMilliseconds = null,
    string? JindanActivePathId = null,
    IReadOnlyDictionary<string, int>? JindanPathGrades = null,
    string? JindanTitle = null);

/// <summary>全服排行榜固定榜别标识与动态技艺榜前缀。</summary>
public static class LeaderboardBoardIds
{
    /// <summary>境界修为榜标识。</summary>
    public const string Realm = "realm";
    /// <summary>身家估值榜标识。</summary>
    public const string Valuation = "valuation";
    /// <summary>灵石资产榜标识。</summary>
    public const string SpiritStone = "spirit-stone";
    /// <summary>宗门综合实力榜标识。</summary>
    public const string Zongmen = "zongmen";
    /// <summary>斗法战绩榜标识。</summary>
    public const string Duel = "duel";

    /// <summary>构造指定生活技艺的分榜标识（<c>technique.&lt;techniqueId&gt;</c>）。</summary>
    public static string Technique(string techniqueId) => $"technique.{techniqueId}";
}

/// <summary>单个全服榜单的摘要元数据（GET /api/v1/leaderboards）。</summary>
/// <param name="BoardId">榜单唯一标识（如 realm、technique.alchemy、valuation、spirit-stone、zongmen、duel）</param>
/// <param name="Kind">榜别大类（realm / technique / valuation / spirit-stone / zongmen / duel）</param>
/// <param name="TechniqueId">当 Kind 为 technique 时对应技艺 ID，否则为 null</param>
/// <param name="ParticipantCount">全服上榜总人数（或宗门总数）</param>
/// <param name="TopScore">榜首主分数；空榜为 null</param>
public sealed record LeaderboardBoardSummaryDto(
    string BoardId,
    string Kind,
    string? TechniqueId,
    int ParticipantCount,
    double? TopScore = null);

/// <summary>全服排行榜总览元数据响应（GET /api/v1/leaderboards）。</summary>
public sealed record LeaderboardIndexDto(
    DateTimeOffset ComputedAt,
    DateTimeOffset NextComputeAt,
    IReadOnlyList<LeaderboardBoardSummaryDto> Boards);

/// <summary>全服排行榜单条名次行（Top 50 条目）。</summary>
public sealed record LeaderboardEntryDto(
    int Rank,
    double Score,
    string DisplayName,
    string Avatar = "player",
    string? PlayerId = null,
    int? RealmLevel = null,
    double? Experience = null,
    double? ExperienceToNext = null,
    double? Valuation = null,
    ValuationBreakdownDto? ValuationBreakdown = null,
    int? TechniqueLevel = null,
    double? TechniqueExp = null,
    double? DuelWins = null,
    double? DuelLosses = null,
    string? ZongmenId = null,
    string? ZongmenName = null,
    string? ZongmenPrefix = null,
    int? MemberCount = null,
    int? HallLevel = null,
    long PlayerSeq = 0);

/// <summary>当前认证玩家在当前榜的本人名次（未上榜时接口下发 null）。</summary>
public sealed record LeaderboardMyRankDto(
    int Rank,
    double Score,
    double? DuelLosses = null,
    int? TechniqueLevel = null);

/// <summary>全服排行榜单榜完整快照响应（GET /api/v1/leaderboards/{boardId}）。</summary>
public sealed record LeaderboardSnapshotDto(
    string BoardId,
    DateTimeOffset ComputedAt,
    DateTimeOffset NextComputeAt,
    int ParticipantCount,
    IReadOnlyList<LeaderboardEntryDto> Entries,
    LeaderboardMyRankDto? MyRank = null);

/// <summary>传书邮件顶栏红点摘要（WS MailSummary 推送与 HTTP 操作回执共享）。</summary>
/// <param name="UnreadCount">未读邮件总数</param>
/// <param name="ClaimableCount">含未领取附件邮件总数</param>
/// <param name="ForceRedDot">零扇出群发广播提示标识：在线群发时置 true，玩家打开邮件中心后按真实汇总覆盖</param>
public sealed record MailSummaryDto(
    int UnreadCount,
    int ClaimableCount,
    bool ForceRedDot = false);

/// <summary>邮件附件条目（与钱包资产 ID/数量同口径）。</summary>
public sealed record MailAttachmentDto(
    string ItemId,
    double Quantity);

/// <summary>邮件列表单行元数据（列表与正文分离，不含 Body 正文，节省列表带宽与内存）。</summary>
/// <param name="MailKey">统一邮件键（群发 `b:{broadcastId}` / 个人 `p:{mailId}`）</param>
/// <param name="Kind">邮件类型：`broadcast` / `personal`</param>
public sealed record MailListItemDto(
    string MailKey,
    string Kind,
    string Title,
    string SenderName,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ExpiresAt,
    bool HasAttachments,
    bool IsRead,
    bool IsClaimed,
    bool OnlyExistingPlayers,
    IReadOnlyList<MailAttachmentDto> Attachments);

/// <summary>单封邮件完整详情（点击展开时按需拉取）。</summary>
public sealed record MailDetailDto(
    string MailKey,
    string Kind,
    string Title,
    string Body,
    string SenderName,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ExpiresAt,
    bool HasAttachments,
    bool IsRead,
    bool IsClaimed,
    bool OnlyExistingPlayers,
    IReadOnlyList<MailAttachmentDto> Attachments);

/// <summary>邮件列表响应（GET /api/v1/mails）。</summary>
public sealed record MailListResponseDto(
    IReadOnlyList<MailListItemDto> Mails,
    MailSummaryDto Summary);

/// <summary>单封邮件详情响应（GET /api/v1/mails/{mailKey}，自动含已读更新后的红点摘要）。</summary>
public sealed record MailDetailResponseDto(
    MailDetailDto Mail,
    MailSummaryDto Summary);

/// <summary>单封标记已读响应（POST /api/v1/mails/{mailKey}/read）。</summary>
public sealed record MailReadResponseDto(
    string MailKey,
    MailSummaryDto Summary);

/// <summary>领取邮件附件响应（单封与一键领取共用）。</summary>
public sealed record MailClaimResponseDto(
    IReadOnlyList<string> ClaimedMailKeys,
    IReadOnlyList<MailAttachmentDto> GrantedAttachments,
    MailSummaryDto Summary);

/// <summary>删除邮件响应（单删与清理已读共用，带未领附件跳过计数）。</summary>
public sealed record MailDeleteResponseDto(
    IReadOnlyList<string> DeletedMailKeys,
    int SkippedUnclaimedCount,
    MailSummaryDto Summary);

/// <summary>每日签到轻量摘要（WS Hello 握手下行，用于点亮红点与判断是否自动弹出签到弹窗）。</summary>
public sealed record CheckinSummaryDto(
    bool CanClaimToday,
    string TodayDate,
    long DayIndex,
    int StreakDays,
    int TotalDays,
    int? LastRewardMerit,
    bool IsBot = false,
    long? MonthlyCardExpiresAtUnixSeconds = null,
    bool MonthlyCardFreeAvatarAvailable = false);

/// <summary>每日签到完整状态响应（GET /api/v1/checkin）。</summary>
public sealed record CheckinStatusDto(
    bool CanClaimToday,
    string TodayDate,
    long DayIndex,
    string? LastClaimDate,
    int StreakDays,
    int TotalDays,
    int? TodayRewardMerit,
    int? LastRewardMerit,
    string? TodayFortuneTier,
    int WeekDays,
    int WeekMerit,
    int WeekDaysMask,
    string? WeekFortuneTier,
    int MonthDays,
    int MonthMerit,
    DateTimeOffset? LastClaimedAt,
    string RewardItemId,
    long NextResetUnixSeconds,
    long? MonthlyCardExpiresAtUnixSeconds = null,
    bool MonthlyCardFreeAvatarAvailable = false);

/// <summary>每日签到领取响应（POST /api/v1/checkin/claim）。</summary>
public sealed record CheckinClaimResponseDto(
    bool Claimed,
    int RewardMerit,
    string RewardItemId,
    CheckinStatusDto Status);

/// <summary>兑换码单项奖励载荷（支持普通物品、货币与可选强化等级装备）。</summary>
public sealed record RedeemRewardDto(
    string ItemId,
    double Quantity,
    int EnhancementLevel = 0);

/// <summary>玩家提交兑换码请求（POST /api/v1/redeem）。</summary>
public sealed record RedeemCodeRequestDto(string Code);

/// <summary>玩家兑换成功响应载荷。</summary>
public sealed record RedeemCodeResponseDto(
    long BatchId,
    string Title,
    string Code,
    IReadOnlyList<RedeemRewardDto> Rewards);
