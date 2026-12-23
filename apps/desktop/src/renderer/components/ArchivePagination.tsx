import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./ui/button.js";

const DEFAULT_PAGE_SIZE = 20;

export interface ArchivePaging {
  filter: string;
  requestedPage: number;
  onPageChange(page: number): void;
}

export function archivePage<T>(items: readonly T[], label: (item: T) => string, { filter, requestedPage }: ArchivePaging, pageSize = DEFAULT_PAGE_SIZE) {
  const matching = filter ? items.filter(item => label(item).toLocaleLowerCase().includes(filter)) : items;
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const page = Math.min(requestedPage, pages - 1);
  return { items: matching.slice(page * pageSize, (page + 1) * pageSize), page, pages };
}

export function ArchivePagination({ label, page, pages, onPageChange }: {
  label: string;
  page: number;
  pages: number;
  onPageChange(page: number): void;
}) {
  if (pages <= 1) return null;
  return <nav className="archive-pagination" aria-label={label}>
    <Button type="button" variant="outline" size="icon-sm" aria-label={`Previous page of ${label}`} disabled={page === 0} onClick={() => onPageChange(page - 1)}><ChevronLeft /></Button>
    <span aria-live="polite">{page + 1} of {pages}</span>
    <Button type="button" variant="outline" size="icon-sm" aria-label={`Next page of ${label}`} disabled={page === pages - 1} onClick={() => onPageChange(page + 1)}><ChevronRight /></Button>
  </nav>;
}
