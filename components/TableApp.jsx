'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import PhotoModal from './PhotoModal';
import TalantModal from './TalantModal';
import TextModal from './TextModal';

const PLACEHOLDER = '/placeholder-user.svg';

const COLUMNS = [
  { key: 'photo', label: 'Расм' },
  { key: 'name', label: 'Ф.И.О' },
  { key: 'dob', label: 'Туғилган йили' },
  { key: 'education', label: 'Маълумоти' },
  { key: 'position', label: 'Лавозими' },
  { key: 'talant', label: 'Талант' },
];

const FILTERS = [
  { key: 'all', label: 'Ҳаммаси' },
  { key: 'talant', label: 'Талант ёзилган' },
  { key: 'notalant', label: 'Талант бўш' },
  { key: 'nophoto', label: 'Расмсиз' },
];

export default function TableApp() {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState({ updatedAt: null, orphans: [], storage: null });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Staged (unsaved) edits
  const [pending, setPending] = useState({}); // id -> { talant?, cleared? }
  const [photos, setPhotos] = useState({}); // id -> { file, preview }

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [modal, setModal] = useState(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState({ text: '', kind: '' });
  const photosRef = useRef(photos);
  photosRef.current = photos;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await fetch('/api/data', { cache: 'no-store' });
      if (res.status === 401) {
        window.location.reload();
        return;
      }
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Маълумотни олиб бўлмади.');
      setRows(data.rows || []);
      setMeta({ updatedAt: data.updatedAt, orphans: data.orphans || [], storage: data.storage });
    } catch (err) {
      setLoadError(String(err?.message || err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const dirtyIds = useMemo(() => {
    const s = new Set(Object.keys(photos));
    for (const [id, p] of Object.entries(pending)) {
      if (p && ('talant' in p || p.cleared)) s.add(id);
    }
    return s;
  }, [pending, photos]);

  // Guard against losing staged edits on reload / tab close.
  useEffect(() => {
    if (!dirtyIds.size) return undefined;
    const handler = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirtyIds.size]);

  const effective = useMemo(
    () =>
      rows.map((row) => {
        const p = pending[row.id];
        const staged = photos[row.id];
        const talant = p && 'talant' in p ? p.talant : row.talant;
        let thumb = row.thumb;
        let hasPhoto = row.hasPhoto;
        if (staged) {
          thumb = staged.preview;
          hasPhoto = true;
        } else if (p?.cleared) {
          thumb = PLACEHOLDER;
          hasPhoto = false;
        }
        return { ...row, talant, thumb, hasPhoto, dirty: dirtyIds.has(row.id) };
      }),
    [rows, pending, photos, dirtyIds],
  );

  const deferredSearch = useDeferredValue(search);

  const visible = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return effective.filter((r) => {
      if (filter === 'talant' && !r.talant.trim()) return false;
      if (filter === 'notalant' && r.talant.trim()) return false;
      if (filter === 'nophoto' && r.hasPhoto) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.education.toLowerCase().includes(q) ||
        r.position.toLowerCase().includes(q) ||
        r.dob.toLowerCase().includes(q) ||
        r.talant.toLowerCase().includes(q)
      );
    });
  }, [effective, deferredSearch, filter]);

  /* --------------------------------------------------------------- staging */

  function stageTalant(id, text) {
    const original = rows.find((r) => r.id === id)?.talant ?? '';
    setPending((prev) => {
      const next = { ...prev };
      const entry = { ...(next[id] || {}) };
      if (text === original) delete entry.talant;
      else entry.talant = text;
      if (Object.keys(entry).length) next[id] = entry;
      else delete next[id];
      return next;
    });
    setStatus({ text: '', kind: '' });
    setModal(null);
  }

  function stagePhoto(id, file, thumbFile, preview) {
    setPhotos((prev) => {
      const old = prev[id];
      if (old?.preview && old.preview.startsWith('blob:')) URL.revokeObjectURL(old.preview);
      return { ...prev, [id]: { file, thumbFile, preview } };
    });
    setPending((prev) => {
      const next = { ...prev };
      if (next[id]?.cleared) {
        const entry = { ...next[id] };
        delete entry.cleared;
        if (Object.keys(entry).length) next[id] = entry;
        else delete next[id];
      }
      return next;
    });
    setStatus({ text: '', kind: '' });
    setModal(null);
  }

  function stageClearPhoto(id) {
    setPhotos((prev) => {
      const old = prev[id];
      if (old?.preview && old.preview.startsWith('blob:')) URL.revokeObjectURL(old.preview);
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const row = rows.find((r) => r.id === id);
    setPending((prev) => {
      const next = { ...prev };
      const entry = { ...(next[id] || {}) };
      if (row?.hasPhoto) entry.cleared = true;
      else delete entry.cleared;
      if (Object.keys(entry).length) next[id] = entry;
      else delete next[id];
      return next;
    });
    setStatus({ text: '', kind: '' });
    setModal(null);
  }

  function discardAll() {
    for (const p of Object.values(photosRef.current)) {
      if (p?.preview?.startsWith('blob:')) URL.revokeObjectURL(p.preview);
    }
    setPhotos({});
    setPending({});
    setStatus({ text: 'Ўзгаришлар бекор қилинди.', kind: '' });
  }

  /* ----------------------------------------------------------------- save */

  async function uploadOne(id, file, name) {
    const form = new FormData();
    form.append('id', id);
    form.append('file', file, name);
    const res = await fetch('/api/photo', { method: 'POST', body: form });
    if (res.status === 401) throw new Error('Сессия тугади. Саҳифани янгилаб, қайта киринг.');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Расмни юклаб бўлмади.');
    return data.url;
  }

  async function saveAll() {
    if (saving || !dirtyIds.size) return;
    setSaving(true);
    setStatus({ text: 'Сақланмоқда…', kind: '' });
    const patch = {};
    // Snapshot what this save covers. Anything staged while the request is in
    // flight must survive it, so only these ids get cleared afterwards.
    const savedPhotos = Object.entries(photos);
    const savedPending = Object.entries(pending);
    const photosSnapshot = new Map(savedPhotos);
    try {
      let done = 0;
      for (const [id, staged] of savedPhotos) {
        done += 1;
        setStatus({ text: `Расм юкланмоқда (${done}/${savedPhotos.length})…`, kind: '' });
        const url = await uploadOne(id, staged.file, 'photo.jpg');
        const thumbUrl = staged.thumbFile ? await uploadOne(id, staged.thumbFile, 'thumb.jpg') : url;
        patch[id] = { ...(patch[id] || {}), photoUrl: url, photoThumbUrl: thumbUrl, photoCleared: null };
      }

      for (const [id, p] of savedPending) {
        if (!p) continue;
        const entry = { ...(patch[id] || {}) };
        if ('talant' in p) entry.talant = p.talant?.trim() ? p.talant : null;
        if (p.cleared) {
          entry.photoUrl = null;
          entry.photoThumbUrl = null;
          entry.photoCleared = true;
        }
        if (Object.keys(entry).length) patch[id] = entry;
      }

      setStatus({ text: 'Сақланмоқда…', kind: '' });
      const res = await fetch('/api/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ patch }),
      });
      if (res.status === 401) throw new Error('Сессия тугади. Саҳифани янгилаб, қайта киринг.');
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Сақлаб бўлмади.');

      const savedPhotoIds = new Set(savedPhotos.map(([id]) => id));
      const savedPendingIds = new Map(savedPending);
      setPhotos((prev) => {
        const next = {};
        for (const [id, val] of Object.entries(prev)) {
          // A photo restaged during the save is a different object - keep it.
          if (savedPhotoIds.has(id) && val === photosSnapshot.get(id)) {
            if (val?.preview?.startsWith('blob:')) URL.revokeObjectURL(val.preview);
          } else {
            next[id] = val;
          }
        }
        return next;
      });
      setPending((prev) => {
        const next = {};
        for (const [id, val] of Object.entries(prev)) {
          if (!(savedPendingIds.has(id) && savedPendingIds.get(id) === val)) next[id] = val;
        }
        return next;
      });
      setRows(data.rows || []);
      setMeta({ updatedAt: data.updatedAt, orphans: data.orphans || [], storage: data.storage });
      setStatus({ text: `Сақланди ✓ (${Object.keys(patch).length} қатор)`, kind: 'ok' });
    } catch (err) {
      setStatus({ text: String(err?.message || err), kind: 'err' });
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    if (dirtyIds.size && !window.confirm('Сақланмаган ўзгаришлар бор. Чиқишни давом эттирасизми?')) return;
    await fetch('/api/logout', { method: 'POST' });
    window.location.reload();
  }

  /* ------------------------------------------------------------------ view */

  const openRow = modal ? rows.find((r) => r.id === modal.id) : null;
  const openEffective = modal ? effective.find((r) => r.id === modal.id) : null;

  return (
    <div className="app">
      <div className="topbar">
        <h1>Талантлар базаси</h1>
        <span className="spacer" />
        <span className="count">
          {visible.length} / {rows.length}
          {meta.updatedAt ? ` · ${new Date(meta.updatedAt).toLocaleDateString('ru-RU')}` : ''}
        </span>
        <button className="iconbtn" type="button" onClick={load} title="Янгилаш" disabled={loading || saving}>
          ↻
        </button>
        <button className="iconbtn" type="button" onClick={logout} title="Чиқиш">
          Чиқиш
        </button>
      </div>

      <div className="toolbar">
        <input
          className="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Излаш…"
          type="search"
          enterKeyHint="search"
        />
        <div className="chips">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className="chip"
              data-on={filter === f.key}
              type="button"
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {meta.storage && !meta.storage.blob && (
        <div className="note">
          Vercel Blob уланмаган: <b>BLOB_READ_WRITE_TOKEN</b> йўқ. Расмларни сақлаш ишламайди.
        </div>
      )}
      {meta.orphans?.length > 0 && (
        <div className="note">
          {meta.orphans.length} та қаторнинг таҳрири сақланган, лекин улар Excel файлида топилмади (исм
          ўзгарган бўлиши мумкин). Матн ўчирилмади — исм тикланса, ўзи қайтади.
        </div>
      )}

      <div className="scroller">
        <div className="grid">
          <div className="row head">
            {COLUMNS.map((c, i) => (
              <div className={`cell${i === 0 ? ' sticky' : ''}`} key={c.key}>
                {c.label}
              </div>
            ))}
          </div>

          {loading ? (
            <div className="center-msg">Юкланмоқда…</div>
          ) : loadError ? (
            <div className="center-msg">
              {loadError}
              <br />
              <button className="btn ghost" style={{ marginTop: 12 }} type="button" onClick={load}>
                Қайта уриниш
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="center-msg">
              Маълумот йўқ. Компьютерда <b>update.bat</b> скриптини ишга туширинг — жадвал шу заҳоти
              тўлдирилади.
            </div>
          ) : visible.length === 0 ? (
            <div className="center-msg">Ҳеч нарса топилмади.</div>
          ) : (
            visible.map((r) => (
              <div className="row body" key={r.id}>
                <div className={`cell sticky${photos[r.id] || pending[r.id]?.cleared ? ' dirty' : ''}`}>
                  <button
                    className="photocell"
                    type="button"
                    onClick={() => setModal({ kind: 'photo', id: r.id })}
                    title="Расмни ўзгартириш"
                  >
                    <img src={r.thumb} alt="" loading="lazy" decoding="async" />
                  </button>
                  {r.photoIsManual && !photos[r.id] ? <span className="badge">қўлда</span> : null}
                </div>

                <div className="cell">
                  <div className="textcell name">{r.name}</div>
                  <button
                    className="expand"
                    type="button"
                    onClick={() => setModal({ kind: 'text', id: r.id, field: 'name' })}
                    title="Тўлиқ кўриш"
                  >
                    ⤢
                  </button>
                </div>

                <div className="cell">
                  <div className="textcell dob">{r.dob}</div>
                </div>

                <div className="cell">
                  <div className="textcell">{r.education}</div>
                  <button
                    className="expand"
                    type="button"
                    onClick={() => setModal({ kind: 'text', id: r.id, field: 'education' })}
                    title="Тўлиқ кўриш"
                  >
                    ⤢
                  </button>
                </div>

                <div className="cell">
                  <div className="textcell">{r.position}</div>
                  <button
                    className="expand"
                    type="button"
                    onClick={() => setModal({ kind: 'text', id: r.id, field: 'position' })}
                    title="Тўлиқ кўриш"
                  >
                    ⤢
                  </button>
                </div>

                <div className={`cell${pending[r.id] && 'talant' in pending[r.id] ? ' dirty' : ''}`}>
                  <button
                    className={`talant${r.talant ? '' : ' empty'}`}
                    type="button"
                    onClick={() => setModal({ kind: 'talant', id: r.id })}
                    title="Талант киритиш"
                  >
                    {r.talant || 'Ёзиш…'}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="savebar">
        <div className={`status ${status.kind}`}>
          {status.text ? (
            status.text
          ) : dirtyIds.size ? (
            <>
              <b>{dirtyIds.size}</b> та қаторда сақланмаган ўзгариш
            </>
          ) : (
            'Ўзгариш йўқ'
          )}
        </div>
        {dirtyIds.size > 0 && !saving && (
          <button className="btn ghost" type="button" onClick={discardAll}>
            Бекор
          </button>
        )}
        <button className="btn primary" type="button" onClick={saveAll} disabled={saving || !dirtyIds.size}>
          {saving ? <span className="spin" /> : `Сақлаш${dirtyIds.size ? ` (${dirtyIds.size})` : ''}`}
        </button>
      </div>

      {modal?.kind === 'photo' && openRow && (
        <PhotoModal
          row={{
            ...openRow,
            // full-size photo in the modal, not the table thumbnail
            photo: photos[modal.id]?.preview || (pending[modal.id]?.cleared ? PLACEHOLDER : openRow.photo),
            hasPhoto: openEffective?.hasPhoto,
          }}
          staged={photos[modal.id] ? { preview: photos[modal.id].preview } : pending[modal.id]?.cleared ? { cleared: true } : null}
          onSave={(file, thumbFile, preview) => stagePhoto(modal.id, file, thumbFile, preview)}
          onClear={() => stageClearPhoto(modal.id)}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === 'talant' && openRow && (
        <TalantModal
          row={openRow}
          initial={openEffective?.talant ?? openRow.talant}
          onSave={(text) => stageTalant(modal.id, text)}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === 'text' && openRow && (
        <TextModal
          row={openRow}
          label={COLUMNS.find((c) => c.key === modal.field)?.label || ''}
          text={openRow[modal.field]}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}
