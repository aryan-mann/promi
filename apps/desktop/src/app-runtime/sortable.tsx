import {
  closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors,
} from "@dnd-kit/core";
import {
  arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

type Item = { id: string | number; label?: string };
type SortableListProps<T> = Pick<ComponentProps<"ol">, "className" | "style" | "aria-label"> & {
  items: readonly T[];
  onChange: (items: T[]) => void;
  renderItem?: (item: T) => ReactNode;
};

export function SortableList<T extends Item>({ items, onChange, renderItem, ...layout }: SortableListProps<T>) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = items.map(item => String(item.id));
  if (new Set(ids).size !== items.length) throw new Error("Give every list item a unique ID.");

  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= items.length || from === to) return;
    onChange(arrayMove([...items], from, to));
  }

  return <DndContext sensors={sensors} collisionDetection={closestCenter}
    onDragEnd={({ active, over }) => {
      if (over) move(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    }}>
    <SortableContext items={ids} strategy={verticalListSortingStrategy}>
      <ol data-ui="stack" {...layout}>
        {items.map((item, index) => {
          const id = String(item.id);
          const label = item.label ?? id;
          return <SortableRow key={id} id={id} label={label} index={index} count={items.length}
            move={to => move(index, to)}>
            {renderItem ? renderItem(item) : label}
          </SortableRow>;
        })}
      </ol>
    </SortableContext>
  </DndContext>;
}

function SortableRow({ id, label, index, count, move, children }: {
  id: string; label: string; index: number; count: number; move: (to: number) => void; children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled: count < 2 });
  return <li ref={setNodeRef} className="relative flex items-center gap-1 rounded-lg border border-border bg-card p-1"
    style={{ transform: CSS.Translate.toString(transform), transition, zIndex: isDragging ? 1 : undefined,
      borderColor: isDragging ? "var(--accent)" : undefined }}>
    <button type="button" data-ui="button" data-variant="ghost" className="shrink-0 px-2"
      ref={setActivatorNodeRef} {...attributes} {...listeners} disabled={count < 2} aria-label={`Reorder ${label}`}
      style={{ touchAction: "none", cursor: isDragging ? "grabbing" : count > 1 ? "grab" : undefined }}>
      <GripVertical size={18} aria-hidden="true" />
    </button>
    <div className="min-w-0 flex-1 wrap-anywhere">{children}</div>
    <button type="button" data-ui="button" data-variant="ghost" className="shrink-0 px-2"
      aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => move(index - 1)}>
      <ChevronUp size={18} aria-hidden="true" />
    </button>
    <button type="button" data-ui="button" data-variant="ghost" className="shrink-0 px-2"
      aria-label={`Move ${label} down`} disabled={index === count - 1} onClick={() => move(index + 1)}>
      <ChevronDown size={18} aria-hidden="true" />
    </button>
  </li>;
}
