import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

export function Dialog({ title, className, onClose, children }: { title: string; className?: string; onClose(): void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current!.showModal(); dialog.current!.focus() }, [])
  return (
    <dialog ref={dialog} tabIndex={-1} className={className} aria-label={title} onClose={() => {
      // The dialog is removed once it has faded out.
      void Promise.allSettled(dialog.current!.getAnimations().map((a) => a.finished)).then(onClose)
    }}>
      <div className="dialog-head">
        <h1>{title}</h1>
        <button className="control" aria-label="Close" title="Close" onClick={() => dialog.current!.close()}><X /></button>
      </div>
      {children}
    </dialog>
  )
}
