import { createServer } from 'node:net'

// 在迁移或安装依赖之前确认监听地址可用。端口号和进程名都不能证明进程归本次启动所有。
for (const port of [5128, 15172]) {
  const server = createServer(socket => socket.destroy())
  const error = await new Promise(resolve => {
    server.once('error', resolve)
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(resolve))
  })
  if (error) {
    console.error(`开发端口 127.0.0.1:${port} 不可用（${error.code}），请先检查已有会话。`)
    process.exitCode = 1
  }
}
