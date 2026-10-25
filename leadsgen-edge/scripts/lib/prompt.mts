const ENTER = new Set(['\r', '\n'])
const BACKSPACE = new Set(['\b', '\u007f'])
const CANCEL = new Set(['\u0003', '\u0004'])
const ESCAPE = '\u001b'

export function canPrompt(): boolean {
  return process.stdin.isTTY === true
}

// Raw mode keeps the terminal from echoing, so the typed value never reaches the screen or history.
export function promptHidden(question: string): Promise<string> {
  const input = process.stdin
  if (!input.isTTY)
    return Promise.reject(new Error('A hidden prompt needs an interactive terminal.'))
  process.stderr.write(question)
  input.setRawMode(true)
  input.setEncoding('utf8')
  input.resume()

  return new Promise((resolve, reject) => {
    let value = ''
    const finish = (error?: Error) => {
      input.off('data', onData)
      input.setRawMode(false)
      input.pause()
      process.stderr.write('\n')
      if (error) reject(error)
      else resolve(value)
    }
    const onData = (chunk: string) => {
      if (chunk.startsWith(ESCAPE)) return
      for (const char of chunk) {
        if (ENTER.has(char)) return finish()
        if (CANCEL.has(char)) return finish(new Error('Cancelled.'))
        if (BACKSPACE.has(char)) value = Array.from(value).slice(0, -1).join('')
        else if (char >= ' ') value += char
      }
    }
    input.on('data', onData)
  })
}
