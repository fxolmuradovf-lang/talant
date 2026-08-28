'use client';

import { useState } from 'react';

export default function Login({ configured }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        window.location.reload();
        return;
      }
      setError(data.error || 'Кириш амалга ошмади.');
    } catch {
      setError('Тармоқ хатоси. Интернетни текширинг.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="loginwrap">
      <form className="loginbox" onSubmit={submit}>
        <h1>Талантлар базаси</h1>
        <p>Давом этиш учун паролни киритинг.</p>
        {!configured && (
          <div className="note" style={{ margin: '0 0 12px' }}>
            <b>SITE_PASSWORD</b> муҳит ўзгарувчиси Vercel’да белгиланмаган. Уни белгилаб, лойиҳани қайта
            деплой қилинг.
          </div>
        )}
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Парол"
          autoComplete="current-password"
          autoFocus
          inputMode="text"
        />
        <button className="btn primary" type="submit" disabled={busy || !password}>
          {busy ? <span className="spin" /> : 'Кириш'}
        </button>
        <p className="err">{error}</p>
      </form>
    </div>
  );
}
