import { useState } from 'react';
import { FolderTree } from './FolderTree';
import { MessageList, type ListScanProgress } from './MessageList';
import { ReadingPane } from './ReadingPane';
import type {
  FolderNode,
  MessageDetail,
  MessageSortOrder,
  MessageSummary,
  SearchFilter,
} from '../types/mail';

type MobilePane = 'folders' | 'messages' | 'reading';

interface MailWorkspaceProps {
  folders: FolderNode[];
  selectedFolderId: string | null;
  selectedFolderName: string;
  messages: MessageSummary[];
  selectedMessageId: string | null;
  activeDetail: MessageDetail | null;
  filter: SearchFilter;
  sortOrder: MessageSortOrder;
  sortAnnouncement: string;
  theme: 'light' | 'dark';
  isFolderLoading: boolean;
  scanProgress: ListScanProgress | null;
  isMessageLoading: boolean;
  isExportingZip: boolean;
  progressText: string | null;
  warnings: string[];
  onDismissWarnings: () => void;
  onSelectFolder: (folderId: string) => void;
  onSelectMessage: (messageId: string) => void;
  onFilterChange: (next: Partial<SearchFilter>) => void;
  onToggleSortOrder: () => void;
  onCancelScan: () => void;
  onExportEml: (messageId: string) => void;
  onExportFolderZip: () => void;
  registerObjectUrls: (urls: string[]) => void;
  revokeObjectUrls: (urls: string[]) => void;
}

export function MailWorkspace({
  folders,
  selectedFolderId,
  selectedFolderName,
  messages,
  selectedMessageId,
  activeDetail,
  filter,
  sortOrder,
  sortAnnouncement,
  theme,
  isFolderLoading,
  scanProgress,
  isMessageLoading,
  isExportingZip,
  progressText,
  warnings,
  onDismissWarnings,
  onSelectFolder,
  onSelectMessage,
  onFilterChange,
  onToggleSortOrder,
  onCancelScan,
  onExportEml,
  onExportFolderZip,
  registerObjectUrls,
  revokeObjectUrls,
}: MailWorkspaceProps) {
  const [mobilePane, setMobilePane] = useState<MobilePane>('messages');

  const handleFolderPick = (folderId: string) => {
    onSelectFolder(folderId);
    setMobilePane('messages');
  };

  const handleMessagePick = (messageId: string) => {
    onSelectMessage(messageId);
    setMobilePane('reading');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(progressText || warnings.length > 0) && (
        <div className="no-print shrink-0">
          {progressText && (
            <div
              className="border-b px-4 py-1.5 text-xs font-medium"
              style={{
                borderColor: 'var(--pb-border)',
                backgroundColor: 'var(--pb-bg-muted)',
                color: 'var(--pb-text-primary)',
              }}
            >
              {progressText}
            </div>
          )}
          {warnings.length > 0 && (
            <div
              className="flex items-center justify-between gap-3 border-b px-4 py-1.5 text-xs"
              style={{
                borderColor: 'var(--pb-warn-border)',
                backgroundColor: 'var(--pb-warn-bg)',
                color: 'var(--pb-warn-text)',
              }}
            >
              <span>{warnings.join(' · ')}</span>
              <button type="button" onClick={onDismissWarnings} className="font-medium underline">
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {/*
        Responsive 3-pane layout:
        - Mobile (< md): single active pane with back buttons (Folders <-> Messages <-> Reading)
        - Tablet (md .. < lg): toggleable Folders or side-by-side Messages + Reading
        - Desktop (lg+): full 3-pane layout simultaneously
      */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <FolderTree
          folders={folders}
          selectedFolderId={selectedFolderId}
          onSelectFolder={handleFolderPick}
          className={mobilePane === 'folders' ? 'flex lg:flex' : 'hidden lg:flex'}
        />

        <MessageList
          folderName={selectedFolderName}
          messages={messages}
          selectedMessageId={selectedMessageId}
          filter={filter}
          sortOrder={sortOrder}
          sortAnnouncement={sortAnnouncement}
          isLoading={isFolderLoading}
          scanProgress={scanProgress}
          isExportingZip={isExportingZip}
          onSelectMessage={handleMessagePick}
          onFilterChange={onFilterChange}
          onToggleSortOrder={onToggleSortOrder}
          onCancelScan={onCancelScan}
          onExportFolderZip={onExportFolderZip}
          onBackToFolders={() => setMobilePane('folders')}
          className={
            mobilePane === 'messages'
              ? 'flex'
              : mobilePane === 'reading'
                ? 'hidden md:flex'
                : 'hidden lg:flex'
          }
        />

        <ReadingPane
          message={activeDetail}
          folderName={selectedFolderName}
          isLoading={isMessageLoading}
          theme={theme}
          onExportEml={onExportEml}
          registerObjectUrls={registerObjectUrls}
          revokeObjectUrls={revokeObjectUrls}
          onBackToMessages={() => setMobilePane('messages')}
          className={mobilePane === 'reading' ? 'flex' : 'hidden md:flex'}
        />
      </div>
    </div>
  );
}
