import React from 'react';
import { useTranslation } from 'react-i18next';
import { MessageList } from '../chat/MessageList';
import { MessageInput } from '../chat/MessageInput';
import { useUIStore } from '../../stores/uiStore';

interface VoiceChatPanelProps {
  channelId: string;
  channelName: string;
}

export function VoiceChatPanel({ channelId, channelName }: VoiceChatPanelProps) {
  const { t } = useTranslation(['voice', 'common']);
  const toggleVoiceChat = useUIStore((s) => s.toggleVoiceChat);

  return (
    <div
      data-testid="voice-chat-panel"
      className="dark-room-recede relative w-[340px] max-w-full wide:min-w-[280px] wide:max-w-[42%] min-h-0 flex-shrink-0 overflow-hidden bg-surface-chat flex flex-col border-l border-border-soft"
    >
      {/* Chat header */}
      <div className="h-12 px-4 flex items-center justify-between shadow-header flex-shrink-0">
        <span className="font-bold text-txt-primary text-[16px] truncate">{t('voice:chatPanel.title')}</span>
        <button
          type="button"
          onClick={toggleVoiceChat}
          className="w-9 h-9 wide:w-7 wide:h-7 flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-interactive-hover transition-colors rounded shrink-0"
          title={t('voice:chatPanel.close')}
          aria-label={t('voice:chatPanel.close')}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
          </svg>
        </button>
      </div>

      {/* Messages */}
      <MessageList channelId={channelId} />

      {/* Input */}
      <MessageInput channelId={channelId} channelName={channelName} />
    </div>
  );
}
