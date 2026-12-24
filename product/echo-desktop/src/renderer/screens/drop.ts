import { useState } from 'preact/hooks';
import type { ProjectSummary } from '../../shared/protocol.js';
import { acceptDrop, canDrop } from '../store.js';

export function useDropTarget(on: ProjectSummary | 'sheet') {
  const [over, setOver] = useState(false);
  const archived = on !== 'sheet' && on.status === 'archived';
  return {
    over,
    handlers: {
      onDragOver: (event: DragEvent) => {
        if (archived || !canDrop(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave: (event: DragEvent) => {
        if (!(event.currentTarget as Node).contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event: DragEvent) => {
        setOver(false);
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0 || archived) return;
        event.preventDefault();
        event.stopPropagation();
        if (files.length === 1) void acceptDrop(files[0]!, on);
      },
    },
  };
}
