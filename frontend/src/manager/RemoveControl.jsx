import { useEffect, useRef, useState } from 'react'

// A Remove button that asks first. The question says what removing means, and focus moves
// to "Keep it", so pressing Enter twice by accident removes nothing.
export default function RemoveControl({ name, consequence, disabled, onRemove }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const keep = useRef(null)
  const remove = useRef(null)
  const wasAsking = useRef(false)

  useEffect(() => {
    if (asking) keep.current?.focus()
    else if (wasAsking.current) remove.current?.focus()
    wasAsking.current = asking
  }, [asking])

  async function confirm() {
    setBusy(true)
    await onRemove()
    setBusy(false)
    setAsking(false)
  }

  if (!asking) {
    return (
      <button ref={remove} type="button" aria-label={`Remove ${name}`} disabled={disabled} onClick={() => setAsking(true)}>
        Remove
      </button>
    )
  }
  return (
    <div className="remove-question" role="group" aria-label={`Confirm removing ${name}`}>
      <p><strong>Remove {name}?</strong> {consequence}</p>
      <div className="manager-actions">
        <button type="button" disabled={busy || disabled} onClick={confirm}>{busy ? 'Removing…' : 'Yes, remove'}</button>
        <button ref={keep} type="button" className="button-quiet" disabled={busy} onClick={() => setAsking(false)}>Keep it</button>
      </div>
    </div>
  )
}
