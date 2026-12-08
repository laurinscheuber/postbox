import { useState } from 'react';
import { AttachmentBrowser } from './AttachmentBrowser';
import { FolderTree } from './FolderTree';
import { MessageList, type ListScanProgress } from './MessageList';
import { ReadingPane, type ReadingViewTab } from './ReadingPane';
import type {
  AttachmentItem,
  FolderNode,
  IndexedAttachmentItem,
  MessageDetail,
  MessageSortOrder,
  MessageSummary,
  SearchFilter,
  SearchScope,
} from '../types/mail';
import type { ConversationThread } from '../utils/threadMessages';

type MobilePane = 'folders' | 'messages' | 'reading';

interface MailWorkspaceProps {
  folders: FolderNode[];
  selectedFolderId: string | null;
  selectedFolderName: string;
  messages: MessageSummary[];
  threads: ConversationThread[];
  threadMode: boolean;
  activeThreadMessages?: MessageSummary[];
  highlightTerms: string[];
  selectedMessageId: string | null;
  activeDetail: MessageDetail | null;
  starredIds: ReadonlySet<string>;
  checkedIds: ReadonlySet<string>;
  workspaceMode: 'messages' | 'attachments';
  attachmentScope: SearchScope;
  indexedAttachments: IndexedAttachmentItem[];
  isScanningAttachments: boolean;
  attachmentScanProgress: {
    scannedFolders: number;
    totalFolders: number;
    scannedMessages: number;
    totalMessages: number;
  } | null;
  filter: SearchFilter;
  sortOrder: MessageSortOrder;
  sortAnnouncement: string;
  theme: 'light' | 'dark';
  isFolderLoading: boolean;
  scanProgress: ListScanProgress | null;
  isMessageLoading: boolean;
  isExportingZip: boolean;
  isExportingBatch: boolean;
  hideReadingPaneOnPrint?: boolean;
  requestedTab?: { tab: ReadingViewTab; seq: number } | null;
  searchFocusSeq?: number;
  progressText: string | null;
  warnings: string[];
  onDismissWarnings: () => void;
  onSelectFolder: (folderId: string) => void;
  onSelectMessage: (messageId: string) => void;
  onLoadThreadMessage: (messageId: string) => Promise<MessageDetail | null>;
  onToggleStar: (messageId: string) => void;
  onToggleCheck: (messageId: string, shiftKey: boolean) => void;
  onSelectAllChecked: (ids: string[]) => void;
  onClearChecked: () => void;
  onToggleThreadMode: () => void;
  onWorkspaceModeChange: (mode: 'messages' | 'attachments') => void;
  onAttachmentScopeChange: (scope: SearchScope) => void;
  onCancelAttachmentScan: () => void;
  onRescanAttachments: () => void;
  onPreviewAttachmentItem: (att: AttachmentItem) => void;
  onPreviewIndexedAttachment: (item: IndexedAttachmentItem) => void;
  onDownloadIndexedAttachment: (item: IndexedAttachmentItem) => void;
  onOpenAttachmentSourceMessage: (item: IndexedAttachmentItem) => void;
  onDownloadSelectedAttachmentsZip: (items: IndexedAttachmentItem[]) => Promise<void>;
  onFilterChange: (next: Partial<SearchFilter>) => void;
  onToggleSortOrder: () => void;
  onCancelScan: () => void;
  onExportEml: (messageId: string) => void;
  onExportFolderZip: () => void;
  onExportSelectedZip: () => void;
  onExportAudit: (format: 'csv' | 'json') => void;
  onPrintSelected: () => void;
  registerObjectUrls: (urls: string[]) => void;
  revokeObjectUrls: (urls: string[]) => void;
}

export function MailWorkspace({
  folders,
  selectedFolderId,
  selectedFolderName,
  messages,
  threads,
  threadMode,
  activeThreadMessages,
  highlightTerms,
  selectedMessageId,
  activeDetail,
  starredIds,
  checkedIds,
  workspaceMode,
  attachmentScope,
  indexedAttachments,
  isScanningAttachments,
  attachmentScanProgress,
  filter,
  sortOrder,
  sortAnnouncement,
  theme,
  isFolderLoading,
  scanProgress,
  isMessageLoading,
  isExportingZip,
  isExportingBatch,
  hideReadingPaneOnPrint = false,
  requestedTab,
  searchFocusSeq,
  progressText,
  warnings,
  onDismissWarnings,
  onSelectFolder,
  onSelectMessage,
  onLoadThreadMessage,
  onToggleStar,
  onToggleCheck,
  onSelectAllChecked,
  onClearChecked,
  onToggleThreadMode,
  onWorkspaceModeChange,
  onAttachmentScopeChange,
  onCancelAttachmentScan,
  onRescanAttachments,
  onPreviewAttachmentItem,
  onPreviewIndexedAttachment,
  onDownloadIndexedAttachment,
  onOpenAttachmentSourceMessage,
  onDownloadSelectedAttachmentsZip,
  onFilterChange,
  onToggleSortOrder,
  onCancelScan,
  onExportEml,
  onExportFolderZip,
  onExportSelectedZip,
  onExportAudit,
  onPrintSelected,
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

  const handleOpenSourceFromAtt = (item: IndexedAttachmentItem) => {
    onOpenAttachmentSourceMessage(item);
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

        {workspaceMode === 'attachments' ? (
          <AttachmentBrowser
            attachments={indexedAttachments}
            isScanning={isScanningAttachments}
            scanProgress={attachmentScanProgress}
            scope={attachmentScope}
            folderName={selectedFolderName}
            onScopeChange={onAttachmentScopeChange}
            onCancelScan={onCancelAttachmentScan}
            onRescan={onRescanAttachments}
            onPreviewAttachment={onPreviewIndexedAttachment}
            onDownloadAttachment={onDownloadIndexedAttachment}
            onOpenSourceMessage={handleOpenSourceFromAtt}
            onDownloadSelectedZip={onDownloadSelectedAttachmentsZip}
            onBackToMessages={() => onWorkspaceModeChange('messages')}
            className="no-print"
          />
        ) : (
          <>
            <MessageList
              folderName={selectedFolderName}
              messages={messages}
              threads={threads}
              threadMode={threadMode}
              highlightTerms={highlightTerms}
              selectedMessageId={selectedMessageId}
              starredIds={starredIds}
              checkedIds={checkedIds}
              filter={filter}
              sortOrder={sortOrder}
              sortAnnouncement={sortAnnouncement}
              isLoading={isFolderLoading}
              scanProgress={scanProgress}
              isExportingZip={isExportingZip}
              isExportingBatch={isExportingBatch}
              searchFocusSeq={searchFocusSeq}
              onSelectMessage={handleMessagePick}
              onToggleStar={onToggleStar}
              onToggleCheck={onToggleCheck}
              onSelectAllChecked={onSelectAllChecked}
              onClearChecked={onClearChecked}
              onToggleThreadMode={onToggleThreadMode}
              onOpenAttachmentsBrowser={() => onWorkspaceModeChange('attachments')}
              onFilterChange={onFilterChange}
              onToggleSortOrder={onToggleSortOrder}
              onCancelScan={onCancelScan}
              onExportFolderZip={onExportFolderZip}
              onExportSelectedZip={onExportSelectedZip}
              onExportAudit={onExportAudit}
              onPrintSelected={onPrintSelected}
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
              highlightTerms={highlightTerms}
              isStarred={Boolean(activeDetail && starredIds.has(activeDetail.id))}
              onToggleStar={onToggleStar}
              onExportEml={onExportEml}
              onPreviewAttachment={onPreviewAttachmentItem}
              threadMessages={activeThreadMessages}
              onSelectMessage={handleMessagePick}
              onLoadThreadMessage={onLoadThreadMessage}
              requestedTab={requestedTab}
              registerObjectUrls={registerObjectUrls}
              revokeObjectUrls={revokeObjectUrls}
              onBackToMessages={() => setMobilePane('messages')}
              className={`${hideReadingPaneOnPrint ? 'no-print ' : ''}${
                mobilePane === 'reading' ? 'flex' : 'hidden md:flex'
              }`}
            />
          </>
        )}
      </div>
    </div>
  );
}
