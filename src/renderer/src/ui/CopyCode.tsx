import { useState } from 'react'

export function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="code">
      <code>{code}</code>
      <button onClick={async () => {
        await navigator.clipboard.writeText(code)
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      }}>{copied ? 'Copied' : 'Copy code'}</button>
    </div>
  )
}
