export type ArchiveFormat = 'pst' | 'ost' | 'msg' | 'eml' | 'mbox';

export type ItemKind = 'mail' | 'calendar' | 'contact' | 'task';

export type FolderKind =
  | 'root'
  | 'inbox'
  | 'sent'
  | 'trash'
  | 'drafts'
  | 'archive'
  | 'junk'
  | 'imported'
  | 'custom';

export interface FolderNode {
  id: string;
  archiveId: string;
  archiveName: string;
  name: string;
  path: string;
  kind: FolderKind;
  totalCount: number;
  unreadCount: number;
  children: FolderNode[];
}

export interface EmailAddress {
  name: string;
  address: string;
}

export interface MessageSummary {
  id: string;
  folderId: string;
  folderPath: string;
  archiveId: string;
  format: ArchiveFormat;
  itemKind?: ItemKind;
  subject: string;
  senderName: string;
  senderAddress: string;
  toSummary: string;
  date: string | null;
  timestamp: number;
  snippet: string;
  hasAttachments: boolean;
  isRead: boolean;
  size?: number;
  conversationTopic?: string;
  messageIdHeader?: string;
  inReplyTo?: string;
  references?: string[];
  searchScore?: number;
  matchSource?: 'subject' | 'sender' | 'recipient' | 'body' | 'attachment';
}

export interface AttachmentItem {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  contentId?: string;
  isInline: boolean;
  data: Uint8Array;
}

export interface IndexedAttachmentItem {
  id: string;
  messageId: string;
  attachmentIndex: number;
  filename: string;
  mimeType: string;
  size: number;
  isInline: boolean;
  messageSubject: string;
  senderName: string;
  senderAddress: string;
  date: string | null;
  timestamp: number;
  folderId: string;
  folderPath: string;
}

export interface MapiPropertyItem {
  tag: string;
  name: string;
  type: string;
  value: string;
}

export interface CalendarEventInfo {
  startDate: string | null;
  endDate: string | null;
  location: string;
  allDay: boolean;
  organizer: string;
  recurrence?: string;
  busyStatus?: string;
}

export interface ContactInfo {
  displayName: string;
  givenName: string;
  surname: string;
  company: string;
  jobTitle: string;
  department: string;
  emails: string[];
  phones: Array<{ label: string; number: string }>;
  website: string;
  address: string;
}

export interface TaskInfo {
  status: string;
  percentComplete: number;
  startDate: string | null;
  dueDate: string | null;
  complete: boolean;
  owner: string;
}

export interface MessageDetail extends MessageSummary {
  from: EmailAddress;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  headersRaw: string;
  htmlBody?: string;
  textBody?: string;
  rawSource?: string;
  mapiProperties?: MapiPropertyItem[];
  attachments: AttachmentItem[];
  calendarEvent?: CalendarEventInfo;
  contactInfo?: ContactInfo;
  taskInfo?: TaskInfo;
}

export type SearchScope = 'folder' | 'archive';

export type MessageSortOrder = 'desc' | 'asc' | 'relevance';

export interface SearchFilter {
  folderId: string;
  scope: SearchScope;
  searchBodies: boolean;
  query: string;
  dateFrom: string;
  dateTo: string;
  hasAttachmentsOnly: boolean;
  starredOnly?: boolean;
  starredIds?: string[];
  minSizeBytes?: number;
  itemKind?: ItemKind | '';
}

export interface LoadedArchiveInfo {
  id: string;
  name: string;
  format: ArchiveFormat;
  size: number;
  messageCount: number;
}

export type WorkerRequest =
  | { type: 'LOAD_FILES'; requestId: string; files: File[] }
  | { type: 'GET_FOLDER_MESSAGES'; requestId: string; folderId: string }
  | { type: 'SEARCH_MESSAGES'; requestId: string; filter: SearchFilter }
  | { type: 'SCAN_ATTACHMENTS'; requestId: string; scope: SearchScope; folderId: string }
  | { type: 'GET_ATTACHMENT_DATA'; requestId: string; messageId: string; attachmentIndex: number }
  | { type: 'PARSE_EMBEDDED_FILE'; requestId: string; filename: string; bytes: Uint8Array }
  | { type: 'GET_MESSAGE_DETAIL'; requestId: string; messageId: string }
  | { type: 'EXPORT_EML'; requestId: string; messageId: string }
  | { type: 'EXPORT_FOLDER_ZIP'; requestId: string; folderId: string }
  | {
      type: 'EXPORT_SELECTED_ZIP';
      requestId: string;
      messageIds: string[];
      includeManifest?: boolean;
    }
  | {
      type: 'EXPORT_AUDIT_REPORT';
      requestId: string;
      messageIds: string[];
      format: 'csv' | 'json';
    }
  | { type: 'CANCEL_TASK'; requestId: string; targetRequestId: string }
  | { type: 'CLEAR_SESSION'; requestId: string };

export type WorkerProgressEvent = {
  type: 'PROGRESS';
  requestId: string;
  label: string;
  current: number;
  total: number;
};

export type WorkerResponse =
  | WorkerProgressEvent
  | {
      type: 'FILES_LOADED';
      requestId: string;
      archives: LoadedArchiveInfo[];
      folders: FolderNode[];
      defaultFolderId: string | null;
      warnings: string[];
    }
  | {
      type: 'FOLDER_MESSAGES_BATCH';
      requestId: string;
      folderId: string;
      batch: MessageSummary[];
      loadedCount: number;
      totalCount: number;
      done: boolean;
      cancelled?: boolean;
    }
  | {
      type: 'SEARCH_RESULTS_BATCH';
      requestId: string;
      batch: MessageSummary[];
      scannedFolders: number;
      totalFolders: number;
      scannedMessages: number;
      totalMessages: number;
      done: boolean;
      cancelled?: boolean;
    }
  | {
      type: 'ATTACHMENTS_BATCH';
      requestId: string;
      batch: IndexedAttachmentItem[];
      scannedFolders: number;
      totalFolders: number;
      scannedMessages: number;
      totalMessages: number;
      done: boolean;
      cancelled?: boolean;
    }
  | {
      type: 'ATTACHMENT_DATA';
      requestId: string;
      attachment: AttachmentItem;
    }
  | {
      type: 'EMBEDDED_MESSAGE_DETAIL';
      requestId: string;
      detail: MessageDetail;
    }
  | {
      type: 'MESSAGE_DETAIL';
      requestId: string;
      detail: MessageDetail;
    }
  | {
      type: 'EML_EXPORTED';
      requestId: string;
      filename: string;
      bytes: Uint8Array;
    }
  | {
      type: 'FOLDER_ZIP_EXPORTED';
      requestId: string;
      filename: string;
      bytes: Uint8Array;
    }
  | {
      type: 'AUDIT_REPORT_EXPORTED';
      requestId: string;
      filename: string;
      mimeType: string;
      bytes: Uint8Array;
    }
  | {
      type: 'TASK_CANCELLED';
      requestId: string;
    }
  | {
      type: 'SESSION_CLEARED';
      requestId: string;
    }
  | {
      type: 'ERROR';
      requestId: string;
      message: string;
    };
