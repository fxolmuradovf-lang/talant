'use client';

import Modal from './Modal';

/** Read-only full-text view for the long Маълумоти / Лавозими cells. */
export default function TextModal({ row, label, text, onClose }) {
  return (
    <Modal
      title={row.name || '—'}
      subtitle={label}
      onClose={onClose}
      footer={
        <button className="btn primary" type="button" onClick={onClose}>
          Ёпиш
        </button>
      }
    >
      <div className="readtext">{text || '—'}</div>
    </Modal>
  );
}
