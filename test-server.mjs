import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, unlinkSync } from 'node:fs'
import { createConnection, createServer as createControlServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { positionals: [action], values } = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string', default: '5174' } },
})

const port = Number(values.port)
const root = fileURLToPath(new URL('.', import.meta.url))
const isWindows = process.platform === 'win32'
const project = createHash('sha256').update(isWindows ? root.toLowerCase() : root).digest('hex').slice(0, 16)
const controlAddress = isWindows
  ? `\\\\.\\pipe\\pdfstencil-stop-${project}-${port}`
  : join(tmpdir(), `pdfstencil-stop-${process.getuid()}-${project}-${port}.sock`)

async function startServer() {
  const { createServer } = await import('vite')
  const vite = await createServer({
    configFile: join(root, 'vite.config.js'),
    server: { host: '127.0.0.1', port, strictPort: true },
  })

  let shutdown
  const control = createControlServer((socket) => {
    socket.on('error', () => {})
    if (!shutdown) {
      control.close()
      shutdown = vite.close()
    }
    shutdown.then(
      () => socket.end('stopped'),
      (error) => socket.end(error.message),
    )
  })

  try {
    await vite.listen()
    // Owning the HTTP port lets us clear a socket left behind by an interrupted run.
    if (!isWindows && lstatSync(controlAddress, { throwIfNoEntry: false })?.isSocket()) {
      unlinkSync(controlAddress)
    }
    await once(control.listen(controlAddress), 'listening')
  } catch (error) {
    await vite.close()
    throw error
  }

  vite.printUrls()
}

async function stopServer() {
  const socket = createConnection(controlAddress).setEncoding('utf8')
  let result = ''
  for await (const chunk of socket) result += chunk
  if (result !== 'stopped') throw new Error(result || 'The server closed without confirming shutdown.')
  console.log(`PDFStencil server on port ${port} stopped.`)
}

try {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Specify a port number from 1 to 65535 with --port.')
  }
  if (action === 'start') await startServer()
  if (action === 'stop') await stopServer()
} catch (error) {
  if (action === 'stop' && ['ENOENT', 'ECONNREFUSED'].includes(error.code)) {
    console.log(`No PDFStencil server started by start-server on port ${port}.`)
  } else {
    console.error(error.message)
    process.exitCode = 1
  }
}
