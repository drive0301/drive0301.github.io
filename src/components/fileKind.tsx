import { ArchiveIcon, DocIcon, FileIcon, ImageIcon, MusicIcon, VideoIcon } from './Icons';

/** Picks an icon from the MIME type or extension. Purely cosmetic: never used to open files. */
export function FileKindIcon({ name, mime, size = 20 }: { name: string; mime: string; size?: number }) {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  if (mime.startsWith('image/')) return <ImageIcon size={size} />;
  if (mime.startsWith('video/')) return <VideoIcon size={size} />;
  if (mime.startsWith('audio/')) return <MusicIcon size={size} />;
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext)) return <ArchiveIcon size={size} />;
  if (mime.startsWith('text/') || ['pdf', 'doc', 'docx', 'odt', 'txt', 'md', 'rtf', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)) {
    return <DocIcon size={size} />;
  }
  return <FileIcon size={size} />;
}

export function fileTypeLabel(name: string, mime: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase() : '';
  if (ext && ext.length <= 6) return ext;
  if (mime) return mime;
  return 'File';
}
