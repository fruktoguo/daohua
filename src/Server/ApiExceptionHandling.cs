namespace Server;

internal static class ApiExceptionHandling
{
    // 开启请求绑定异常时，非法参数、错误媒体类型及超限请求体仍应保留框架判定的客户端错误状态。
    internal static void UseApiExceptionHandler(this WebApplication app)
        => app.UseExceptionHandler(new ExceptionHandlerOptions
        {
            StatusCodeSelector = static error => error is BadHttpRequestException { StatusCode: >= 400 and < 500 } request
                ? request.StatusCode
                : StatusCodes.Status500InternalServerError
        });
}
