'use client';

import { useState } from 'react';
import Modal from './Modal';

const MAX = 8000;

export default function TalantModal({ row, initial, onSave, onClose }) {
  const [text, setText] = useState(initial ?? '');
  const [confirmClose, setConfirmClose] = useState(false);
  const changed = text !== (initial ?? '');

  function requestClose() {
    if (changed && !confirmClose) {
      setConfirmClose(true);
      return;
    }
    onClose();
  }

  return (
    <Modal
      title={row.name || '—'}
      subtitle="Талант — матнни киритиб «Сақлаш» ни босинг"
      onClose={requestClose}
      footer={
        <>
          {text ? (
            <button className="btn danger" type="button" onClick={() => setText('')}>
              Тозалаш
            </button>
          ) : null}
          <button className="btn ghost" type="button" onClick={requestClose}>
            Бекор қилиш
          </button>
          <button className="btn primary" type="button" onClick={() => onSave(text)}>
            Сақлаш
          </button>
        </>
      }
    >
      {confirmClose && (
        <div className="note" style={{ margin: '0 0 10px' }}>
          Ёзилган матн сақланмади. Чиқиб кетсангиз, у йўқолади. Чиқиш учун «Бекор қилиш» ни яна босинг.
        </div>
      )}
      <textarea
        value={text}
        maxLength={MAX}
        onChange={(e) => setText(e.target.value)}
        placeholder="Масалан: шахмат, футбол, дутор, IT, чет тиллари..."
        autoFocus
      />
      <div className="hint">
        <span>{changed ? 'Ўзгартирилди' : 'Ўзгартирилмаган'}</span>
        <span>
          {text.length} / {MAX}
        </span>
      </div>
    </Modal>
  );
}
