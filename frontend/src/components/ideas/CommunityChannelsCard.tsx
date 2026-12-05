import React from 'react';
import { MessageSquare, Megaphone } from 'lucide-react';
import { cn } from '@/utils/cn';

export const WHATSAPP_ICON_PATH =
  'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z';

const CHANNELS = [
  {
    key: 'discord',
    href: 'https://discord.gg/SwaJqVftV',
    label: 'Discord',
    description: 'Chat with builders',
    icon: (className: string) => (
      <MessageSquare className={className} />
    ),
  },
  {
    key: 'whatsapp',
    href: 'https://whatsapp.com/channel/0029VbEnKwi5Ui2bHYLMoo0d',
    label: 'WhatsApp',
    description: 'Product updates',
    icon: (className: string) => (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d={WHATSAPP_ICON_PATH} />
      </svg>
    ),
  },
] as const;

interface CommunityChannelsCardProps {
  /** 'grid' = 2-col sidebar card, 'row' = horizontal strip for mobile */
  variant?: 'grid' | 'row';
  className?: string;
}

export const CommunityChannelsCard: React.FC<CommunityChannelsCardProps> = ({
  variant = 'grid',
  className,
}) => {
  const isRow = variant === 'row';

  return (
    <div
      className={cn(
        isRow
          ? 'rounded-2xl border border-surface-border bg-surface-white p-4 shadow-2xs'
          : 'rounded-2xl border border-surface-border bg-surface-white p-4 shadow-2xs space-y-3',
        className
      )}
    >
      <div className="flex items-center gap-2">
        <Megaphone className="h-4 w-4 text-brand-royal shrink-0" />
        <h3 className="text-sm font-semibold text-typography-navy">
          Join the Community
        </h3>
      </div>
      <div
        className={cn(
          isRow
            ? 'grid grid-cols-2 gap-2.5'
            : 'grid grid-cols-2 gap-2.5'
        )}
      >
        {CHANNELS.map((channel) => (
          <a
            key={channel.key}
            href={channel.href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              'flex flex-col items-center gap-1.5 rounded-xl border border-surface-border/70 bg-surface-soft/50 p-3 text-center transition-colors hover:border-brand-pale hover:bg-brand-ice/30',
              isRow && 'p-2.5'
            )}
          >
            {channel.icon('h-5 w-5 text-brand-royal')}
            <span className="text-[11px] font-semibold text-typography-navy leading-tight">
              {channel.label}
            </span>
            <span className="text-[10px] text-typography-muted leading-tight">
              {channel.description}
            </span>
          </a>
        ))}
      </div>
    </div>
  );
};
