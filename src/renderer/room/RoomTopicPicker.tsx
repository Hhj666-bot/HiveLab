import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Trash2 } from 'lucide-react';
import type { RoomThread } from '../../shared/types';
import { DeleteSessionDialog } from '../delete-session-dialog';
import { t } from '../i18n';
import { IconButton, shortDateTime } from '../ui';

function topicLabel(topic: RoomThread) {
  const status = topic.archivedAt ? t("归档 · ") : t("当前 · ");
  const date = topic.lastMessageAt ? shortDateTime(topic.lastMessageAt) : t("暂无对话");
  return `${status}${date} · ${topic.title}`;
}

export function RoomTopicPicker({ threads, selectedId, disabled, onSelect, deleteDisabled, onDelete }: {
  threads: RoomThread[];
  selectedId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  deleteDisabled?: boolean;
  onDelete?: (id: string, deleteFiles: boolean) => Promise<void>;
}) {
  const pickerId = useId();
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<RoomThread>();
  const selected = threads.find(topic => topic.id === selectedId);
  const label = t("话题记录");
  const empty = t("当前文件夹暂无话题");

  useEffect(() => {
    if (disabled) popup.current?.hidePopover();
  }, [disabled]);

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const row = (event.target as HTMLElement).closest('.desk-topic-row');
    const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling;
    const choice = next?.querySelector<HTMLButtonElement>('.desk-topic-choice');
    if (choice) {
      event.preventDefault();
      choice.focus();
    }
  }

  if (!onDelete) return <label className="topic-picker">
    <select aria-label={label} title={selected?.title} value={selectedId} disabled={disabled} onChange={event => onSelect(event.target.value)}>
      {!threads.length && <option value="">{empty}</option>}
      {threads.map(topic => <option key={topic.id} value={topic.id}>{topicLabel(topic)}</option>)}
    </select>
  </label>;

  return <div className="topic-picker">
    <button type="button" className="desk-topic-trigger" role="combobox" aria-label={label} aria-description={selected?.title}
      title={selected?.title} aria-haspopup="dialog" aria-expanded={open} aria-controls={pickerId} popoverTarget={pickerId} disabled={disabled}>
      <span>{selected ? topicLabel(selected) : empty}</span><ChevronDown size={14} aria-hidden="true" />
    </button>
    <div id={pickerId} ref={popup} popover="auto" role="dialog" aria-label={label} className={`select-popover desk-topic-popover${open ? ' open' : ''}`}
      onKeyDown={moveFocus} onToggle={event => {
        const shown = event.newState === 'open';
        setOpen(shown);
        if (shown) {
          const node = event.currentTarget;
          (node.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? node.querySelector<HTMLButtonElement>('.desk-topic-choice'))?.focus();
        }
      }}>
      <ul>
        {threads.map(topic => <li className="desk-topic-row" key={topic.id}>
          <button type="button" className="desk-topic-choice" aria-current={topic.id === selectedId || undefined} title={topic.title}
            onClick={() => { popup.current?.hidePopover(); if (topic.id !== selectedId) onSelect(topic.id); }}>
            <span>{topicLabel(topic)}</span>{topic.id === selectedId && <Check size={15} aria-hidden="true" />}
          </button>
          <IconButton className="desk-topic-delete" label={t("删除话题「{0}」", topic.title)} disabled={deleteDisabled}
            onClick={() => { popup.current?.hidePopover(); setDeleting(topic); }}><Trash2 size={15} aria-hidden="true" /></IconButton>
        </li>)}
      </ul>
    </div>
    {deleting && <DeleteSessionDialog title={deleting.title} onClose={() => setDeleting(undefined)}
      onDelete={deleteFiles => onDelete(deleting.id, deleteFiles)} />}
  </div>;
}
