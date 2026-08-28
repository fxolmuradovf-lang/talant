'use client';

import { useEffect, useRef, useState } from 'react';
import Modal from './Modal';

const PLACEHOLDER = '/placeholder-user.svg';
const MAX_EDGE = 1200;
const THUMB_EDGE = 320;
const MAX_MB = 3.8;

async function encode(bitmap, maxEdge, qualities, name) {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  for (const q of qualities) {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
    if (!blob) break;
    if (blob.size <= MAX_MB * 1024 * 1024) return new File([blob], name, { type: 'image/jpeg' });
  }
  throw new Error('Расмни кичрайтириб бўлмади.');
}

/**
 * Downscale in the browser and produce two sizes. The thumbnail matters: the
 * table shows a ~44px cell, and without one a phone would pull the full 1200px
 * image for every hand-uploaded photo on the page.
 */
async function normalizeImage(file) {
  const bitmap = await loadBitmap(file);
  try {
    const full = await encode(bitmap, MAX_EDGE, [0.85, 0.7, 0.55, 0.4], 'photo.jpg');
    const thumb = await encode(bitmap, THUMB_EDGE, [0.78], 'thumb.jpg');
    return { full, thumb };
  } finally {
    if (bitmap.close) bitmap.close();
  }
}

function loadBitmap(file) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file).catch(() => loadViaImg(file));
  }
  return loadViaImg(file);
}

function loadViaImg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Файлни расм сифатида очиб бўлмади.'));
    };
    img.src = url;
  });
}

export default function PhotoModal({ row, staged, onSave, onClear, onClose }) {
  const [files, setFiles] = useState(null);
  const [preview, setPreview] = useState(staged?.preview || row.photo || PLACEHOLDER);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cleared, setCleared] = useState(Boolean(staged?.cleared));
  const localUrl = useRef(null);

  useEffect(
    () => () => {
      if (localUrl.current) URL.revokeObjectURL(localUrl.current);
    },
    [],
  );

  async function pick(e) {
    const chosen = e.target.files?.[0];
    e.target.value = '';
    if (!chosen) return;
    setError('');
    setBusy(true);
    try {
      if (!chosen.type.startsWith('image/') && !/\.(jpe?g|png|webp|bmp|gif)$/i.test(chosen.name)) {
        throw new Error('Фақат расм файлини танланг (JPG, PNG, WEBP).');
      }
      const normalized = await normalizeImage(chosen);
      if (localUrl.current) URL.revokeObjectURL(localUrl.current);
      localUrl.current = URL.createObjectURL(normalized.full);
      setFiles(normalized);
      setPreview(localUrl.current);
      setCleared(false);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy(false);
    }
  }

  const changed = Boolean(files) || cleared !== Boolean(staged?.cleared);

  return (
    <Modal
      title={row.name || '—'}
      subtitle="Расм — компьютер ёки телефондан юклаш"
      onClose={onClose}
      footer={
        <>
          {(row.hasPhoto || staged) && !cleared && (
            <button
              className="btn danger"
              type="button"
              onClick={() => {
                if (localUrl.current) {
                  URL.revokeObjectURL(localUrl.current);
                  localUrl.current = null;
                }
                setCleared(true);
                setFiles(null);
                setPreview(PLACEHOLDER);
              }}
            >
              Ўчириш
            </button>
          )}
          <button className="btn ghost" type="button" onClick={onClose}>
            Бекор қилиш
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={busy || !changed}
            onClick={() => {
              if (cleared) {
                onClear();
              } else if (files) {
                onSave(files.full, files.thumb, localUrl.current);
                localUrl.current = null; // ownership passes to the table
              }
            }}
          >
            Сақлаш
          </button>
        </>
      }
    >
      <img className="photoprev" src={preview} alt="" />
      <div className="picker">
        <label>
          <input type="file" accept="image/*" onChange={pick} />
          <span className="pickbtn">{busy ? <span className="spin" /> : 'Файлдан расм танлаш'}</span>
        </label>
        <label>
          <input type="file" accept="image/*" capture="environment" onChange={pick} />
          <span className="pickbtn">Камерадан суратга олиш</span>
        </label>
      </div>
      {error ? (
        <p style={{ color: 'var(--danger)', fontSize: 13, marginTop: 10 }}>{error}</p>
      ) : (
        <p className="hint">
          <span>
            {cleared
              ? 'Расм ўчирилади — намунавий расм кўринади.'
              : row.photoIsManual
                ? 'Ҳозирги расм қўлда юкланган.'
                : row.hasPhoto
                  ? 'Ҳозирги расм ҳужжатдан олинган.'
                  : 'Ҳозир расм йўқ.'}
          </span>
          <span>макс. 1200px</span>
        </p>
      )}
    </Modal>
  );
}
