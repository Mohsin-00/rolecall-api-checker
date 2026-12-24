import { useState } from 'react'
import { api, useData } from '../api.ts'
import { useUser } from '../session.tsx'
import { Copyable, Dialog, Field, Notice, useTask, WhatsAppIcon, When } from './ui.tsx'

export const whatsAppUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`

export function WhatsAppLink({ text, label = 'Share on WhatsApp', primary }: { text: string; label?: string; primary?: boolean }) {
  return (
    <a className={`button ${primary ? 'primary' : ''}`} href={whatsAppUrl(text)} target="_blank" rel="noreferrer">
      <WhatsAppIcon /> {label}
    </a>
  )
}

interface Share {
  id: string
  createdBy: string
  expiresAt: string
}

/** Sends a short summary, with a link that opens the report without an account. */
export function ShareDialog({ projectId, runId, message, onClose }: { projectId: string; runId: string; message: string; onClose: () => void }) {
  const user = useUser()
  const path = `/projects/${projectId}/runs/${runId}/shares`
  const { data, reload } = useData<{ shares: Share[] }>(path)
  const [text, setText] = useState(message)
  const [days, setDays] = useState('7')
  const [link, setLink] = useState<string | null>(null)
  const task = useTask()
  const full = link ? `${text}\n${link}` : text

  return (
    <Dialog title="Share this report" onClose={onClose}>
      <div className="form">
        <Field label="Message">
          <textarea rows={5} value={text} onChange={(event) => setText(event.target.value)} />
        </Field>
        {user.canEdit && !link && (
          <div className="field">
            <span>Link to the full report</span>
            <div className="actions">
              <select aria-label="How long the link works" value={days} onChange={(event) => setDays(event.target.value)} style={{ width: 'auto' }}>
                <option value="1">Works for 1 day</option>
                <option value="7">Works for 7 days</option>
                <option value="30">Works for 30 days</option>
              </select>
              <button
                type="button"
                className="button"
                disabled={task.busy}
                onClick={() => task.run(async () => {
                  const created = await api.post<{ link: string }>(path, { days: Number(days) })
                  setLink(created.link)
                  await reload()
                })}
              >
                Add a link
              </button>
            </div>
            <small>Anyone who has the link can read this report. They cannot see anything else.</small>
          </div>
        )}
        {link && <Copyable value={link} />}
        {task.error && <Notice kind="bad">{task.error}</Notice>}
        <div className="actions"><WhatsAppLink text={full} primary /></div>
        {data && data.shares.length > 0 && (
          <div className="field">
            <span>Links that work now</span>
            <ul>
              {data.shares.map((share) => (
                <li key={share.id} className="small">
                  Made by {share.createdBy}, works until <When at={share.expiresAt} time={false} />.{' '}
                  {user.canEdit && (
                    <button
                      type="button"
                      className="link danger"
                      onClick={() => task.run(async () => {
                        await api.delete(`${path}/${share.id}`)
                        setLink(null)
                        await reload()
                      })}
                    >
                      Turn off
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  )
}
