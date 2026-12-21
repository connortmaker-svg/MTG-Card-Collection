import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  DollarSign,
  Check,
  Sparkles,
  Image as ImageIcon,
  Upload,
  Loader2,
  Layers,
  Link2,
} from 'lucide-react';
import type { CardData, ProxyArtMode } from '../../types';
import {
  buildProxyCardData,
  formatUsd,
  getProxyArtMode,
  isProxyCard,
} from '../../utils/mtg';
import { uploadCustomCardArtFile } from '../../utils/customArt';

interface PaidCostDialogProps {
  card: CardData;
  isFoil: boolean;
  quantity?: number;
  confirmLabel?: string;
  initialProxyMode?: boolean;
  allowProxyToggle?: boolean;
  onConfirm: (paidPerCopy: number, resolvedCard: CardData) => void;
  onCancel: () => void;
}

export const PaidCostDialog: React.FC<PaidCostDialogProps> = ({
  card,
  isFoil,
  quantity = 1,
  confirmLabel = 'ADD TO COLLECTION',
  initialProxyMode = false,
  allowProxyToggle = true,
  onConfirm,
  onCancel,
}) => {
  const alreadyProxy = isProxyCard(card);
  const existingProxyKind = getProxyArtMode(card);
  const marketUnit = isFoil
    ? card.priceUsdFoil ?? card.priceUsd ?? null
    : card.priceUsd ?? card.priceUsdFoil ?? null;

  const [isProxy, setIsProxy] = useState<boolean>(alreadyProxy || initialProxyMode);
  const [proxyKind, setProxyKind] = useState<ProxyArtMode>(
    existingProxyKind || 'official-art'
  );
  const [customImageUrl, setCustomImageUrl] = useState<string>(
    existingProxyKind === 'custom-art' ? card.imageNormal || '' : ''
  );
  const [customBackImageUrl, setCustomBackImageUrl] = useState<string>(
    existingProxyKind === 'custom-art' ? card.backImageNormal || '' : ''
  );
  const [customArtName, setCustomArtName] = useState<string>(card.customArtName || '');
  const [uploadingArt, setUploadingArt] = useState(false);
  const [uploadingBackArt, setUploadingBackArt] = useState(false);
  const [artError, setArtError] = useState<string | null>(null);

  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const backFileInputRef = useRef<HTMLInputElement>(null);

  const isDoubleFaced = Boolean(
    card.backImageNormal || (card.faces && card.faces.length > 1)
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const handleArtFileSelect = async (file: File, isBack = false) => {
    setArtError(null);
    if (isBack) setUploadingBackArt(true);
    else setUploadingArt(true);
    try {
      const url = await uploadCustomCardArtFile(file);
      if (isBack) setCustomBackImageUrl(url);
      else setCustomImageUrl(url);
    } catch (err: unknown) {
      setArtError(err instanceof Error ? err.message : 'Failed to upload custom artwork.');
    } finally {
      if (isBack) setUploadingBackArt(false);
      else setUploadingArt(false);
    }
  };

  const submitValue = (raw: string) => {
    const cleaned = raw.replace(/[$,\s]/g, '').trim();
    if (!cleaned) {
      setError(
        isProxy
          ? 'Enter proxy cost per copy (or click $0.00 / quick preset).'
          : 'Enter what you paid per copy (or click $0 Pull / Use Market).'
      );
      return;
    }
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError('Enter a valid non-negative dollar amount.');
      return;
    }

    let resolvedCard = card;
    if (isProxy) {
      if (proxyKind === 'custom-art') {
        const trimmedUrl = customImageUrl.trim();
        if (!trimmedUrl) {
          setArtError('Upload your custom artwork image or paste an image URL first.');
          return;
        }
        if (
          !trimmedUrl.startsWith('/api/custom-art/') &&
          !/^https?:\/\//i.test(trimmedUrl)
        ) {
          setArtError('Custom artwork URL must start with http:// or https://, or upload a file.');
          return;
        }
      }

      if (alreadyProxy && existingProxyKind === proxyKind) {
        // Keep existing proxy ID when adding more copies of the same proxy entry
        resolvedCard =
          proxyKind === 'custom-art'
            ? buildProxyCardData(card, {
                proxyKind: 'custom-art',
                customImageUrl: customImageUrl.trim(),
                customBackImageUrl: customBackImageUrl.trim() || undefined,
                customArtName,
                existingProxyId: card.id,
              })
            : card;
      } else {
        resolvedCard = buildProxyCardData(card, {
          proxyKind,
          customImageUrl: proxyKind === 'custom-art' ? customImageUrl.trim() : undefined,
          customBackImageUrl:
            proxyKind === 'custom-art' ? customBackImageUrl.trim() || undefined : undefined,
          customArtName: proxyKind === 'custom-art' ? customArtName : undefined,
        });
      }
    }

    onConfirm(Math.round(parsed * 100) / 100, resolvedCard);
  };

  const previewThumb =
    isProxy && proxyKind === 'custom-art' && customImageUrl.trim()
      ? customImageUrl.trim()
      : card.imageSmall || card.imageNormal;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        className="arena-panel-gold w-full max-w-lg max-h-[92vh] flex flex-col rounded-[3px] overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`px-4 py-3 flex items-center justify-between gap-2 shrink-0 ${
            isProxy
              ? 'bg-gradient-to-b from-[#5a2d82] to-[#391859] border-b border-[#cfa8ff]/60'
              : 'wood-bar'
          }`}
        >
          <div className="flex items-center gap-2 font-arena text-sm font-bold text-[#f3dc8f] tracking-wider">
            {isProxy ? (
              <Sparkles className="w-4 h-4 text-[#e8d2ff]" />
            ) : (
              <DollarSign className="w-4 h-4" />
            )}
            {isProxy ? 'ADD PROXY / CUSTOM ART CARD' : 'WHAT DID YOU PAY?'}
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-[#f0e4c6] hover:text-[#f3dc8f] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5 overflow-y-auto">
          {/* Card Preview Header */}
          <div className="flex items-center gap-3 parch-inset p-2.5">
            {previewThumb ? (
              <img
                src={previewThumb}
                alt={card.name}
                className="w-12 h-16 rounded object-cover border border-[#5c4318] shrink-0 bg-[#140c06]"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-semibold text-sm text-[#2a1606] truncate">
                  {quantity > 1 ? `${quantity}× ` : ''}
                  {card.name}
                </span>
                {isProxy && (
                  <span className="px-1.5 py-0.5 rounded-[2px] text-[9px] font-arena font-bold uppercase tracking-wider bg-[#5a2d82] text-[#f7f0ff] border border-[#cfa8ff]">
                    {proxyKind === 'custom-art' ? 'Custom Art Proxy' : 'Proxy'}
                  </span>
                )}
              </div>
              <div className="text-xs font-mono-num text-[#5a4325]">
                {card.setCode} #{card.collectorNumber} {isFoil ? '• ★ Foil' : '• Non-Foil'}
              </div>
              <div className="text-xs font-mono-num font-bold text-[#2f6e3a] mt-0.5">
                {isProxy
                  ? `Real card market ref: ${formatUsd(marketUnit)} (tracked separately in Proxy $ Pool)`
                  : `Market: ${formatUsd(marketUnit)} / copy`}
              </div>
            </div>
          </div>

          {/* Real Card vs Proxy Card Toggle */}
          {allowProxyToggle && !alreadyProxy && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsProxy(false);
                  setError(null);
                  setArtError(null);
                }}
                className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                  !isProxy
                    ? 'bg-[#f8e7b8] border-[#6b4c14] text-[#2a1c0d] ring-2 ring-[#c9a24a]'
                    : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                }`}
              >
                <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#4a2c0c]">
                  <Layers className="w-3.5 h-3.5 text-[#8a6518]" />
                  Real Magic Card
                </div>
                <div className="text-[11px] text-[#5a4325] mt-0.5">
                  Real collection &amp; portfolio value
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsProxy(true);
                  setError(null);
                }}
                className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                  isProxy
                    ? 'bg-[#efe3ff] border-[#5a2d82] text-[#2c1245] ring-2 ring-[#8a52c4]'
                    : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                }`}
              >
                <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#431c66]">
                  <Sparkles className="w-3.5 h-3.5 text-[#5a2d82]" />
                  Proxy / Custom Art
                </div>
                <div className="text-[11px] text-[#5a4325] mt-0.5">
                  Separate Proxy $ spend pool
                </div>
              </button>
            </div>
          )}

          {/* HIGHLIGHTED PROXY ARTWORK MODE BOX */}
          {isProxy && (
            <div className="rounded-[4px] border-2 border-[#6b3fa0] bg-[#f4ebff] p-3.5 space-y-3 shadow-inner">
              <div className="flex items-center justify-between gap-2">
                <span className="font-arena text-[11px] font-black uppercase tracking-wider text-[#3b1560] flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5 text-[#6b3fa0]" />
                  PROXY ARTWORK TYPE — CHOOSE ONE
                </span>
                <span className="px-1.5 py-0.5 rounded-[2px] bg-[#5a2d82] text-[#f7f0ff] text-[9px] font-arena font-bold uppercase">
                  Separate $ Pool
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setProxyKind('official-art');
                    setArtError(null);
                  }}
                  className={`p-2.5 rounded-[3px] border-2 text-left transition-all cursor-pointer ${
                    proxyKind === 'official-art'
                      ? 'bg-white border-[#5a2d82] ring-1 ring-[#8a52c4] shadow-sm'
                      : 'bg-[#fbf7ff] border-[#cbb2e8] opacity-80 hover:opacity-100'
                  }`}
                >
                  <div className="font-arena text-xs font-bold text-[#3b1560] flex items-center justify-between gap-1">
                    <span>Proxy of Actual Magic Card</span>
                    {proxyKind === 'official-art' && (
                      <Check className="w-3.5 h-3.5 text-[#5a2d82] shrink-0" />
                    )}
                  </div>
                  <div className="text-[11px] text-[#52396e] mt-0.5">
                    Uses the real card&apos;s official art ({card.setCode} #{card.collectorNumber})
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setProxyKind('custom-art');
                    setArtError(null);
                  }}
                  className={`p-2.5 rounded-[3px] border-2 text-left transition-all cursor-pointer ${
                    proxyKind === 'custom-art'
                      ? 'bg-white border-[#a12676] ring-1 ring-[#d457a7] shadow-sm'
                      : 'bg-[#fbf7ff] border-[#cbb2e8] opacity-80 hover:opacity-100'
                  }`}
                >
                  <div className="font-arena text-xs font-bold text-[#6e124e] flex items-center justify-between gap-1">
                    <span>My Custom Artwork</span>
                    {proxyKind === 'custom-art' && (
                      <Check className="w-3.5 h-3.5 text-[#a12676] shrink-0" />
                    )}
                  </div>
                  <div className="text-[11px] text-[#52396e] mt-0.5">
                    Upload your own art / custom render or paste a URL
                  </div>
                </button>
              </div>

              {/* Custom Artwork Uploader & URL Input */}
              {proxyKind === 'custom-art' && (
                <div className="space-y-2.5 pt-2 border-t border-[#cbb2e8]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={uploadingArt}
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-[2px] bg-[#6e124e] hover:bg-[#8a1a63] text-white border border-[#e39ac9]/60 text-xs font-arena font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {uploadingArt ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      {uploadingArt
                        ? 'Uploading...'
                        : customImageUrl
                          ? 'Replace Front Artwork'
                          : 'Upload Artwork Image'}
                    </button>

                    {isDoubleFaced && (
                      <button
                        type="button"
                        disabled={uploadingBackArt}
                        onClick={() => backFileInputRef.current?.click()}
                        className="px-2.5 py-1.5 rounded-[2px] bg-[#efe3ff] hover:bg-[#e4d0ff] text-[#431c66] border border-[#8a52c4] text-[11px] font-arena font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        {uploadingBackArt ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Upload className="w-3 h-3" />
                        )}
                        {customBackImageUrl ? 'Replace Back Art' : 'Optional Back Art'}
                      </button>
                    )}

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleArtFileSelect(f, false);
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={backFileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleArtFileSelect(f, true);
                        e.target.value = '';
                      }}
                    />
                  </div>

                  <div className="relative">
                    <Link2 className="w-3.5 h-3.5 text-[#5a2d82] absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={customImageUrl}
                      onChange={(e) => {
                        setCustomImageUrl(e.target.value);
                        setArtError(null);
                      }}
                      placeholder="...or paste an image URL (https://...)"
                      className="parch-input w-full pl-8 pr-3 py-1.5 text-xs"
                    />
                  </div>

                  <input
                    type="text"
                    value={customArtName}
                    onChange={(e) => setCustomArtName(e.target.value)}
                    placeholder="Optional artwork label / artist (e.g. Custom Alter, MPCFill, Painted by...)"
                    className="parch-input w-full px-2.5 py-1.5 text-xs"
                  />

                  {artError && (
                    <div className="text-xs font-semibold text-[#9e2a1e]">{artError}</div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Price Paid Section */}
          <div className="space-y-2">
            <label
              className={`block text-[11px] font-arena font-bold uppercase tracking-wider ${
                isProxy ? 'text-[#431c66]' : 'text-[#4a2c0c]'
              }`}
            >
              {isProxy
                ? 'PROXY COST PAID PER COPY (USD — SEPARATE PROXY POOL) *'
                : 'PRICE PAID PER COPY (USD) *'}
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-mono-num font-bold text-[#5a4325]">
                $
              </span>
              <input
                type="number"
                min="0"
                step="0.01"
                autoFocus={!isProxy || proxyKind === 'official-art'}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitValue(input);
                }}
                placeholder="0.00"
                className="parch-input w-full pl-7 pr-3 py-2 text-sm font-mono-num font-bold"
              />
            </div>

            {isProxy ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { label: '$0.00 (Self-Printed)', val: '0' },
                  { label: '$0.50', val: '0.50' },
                  { label: '$1.00', val: '1.00' },
                  { label: '$2.50', val: '2.50' },
                ].map((preset) => (
                  <button
                    key={preset.val}
                    type="button"
                    onClick={() => submitValue(preset.val)}
                    className="px-2.5 py-1 rounded-[2px] bg-[#efe3ff] hover:bg-[#e1caff] text-[#3b1560] border border-[#8a52c4] text-[11px] font-semibold cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => submitValue('0')}
                  className="arena-btn-secondary px-2.5 py-1 text-[11px] cursor-pointer"
                >
                  $0.00 (Pulled / Gift)
                </button>
                {marketUnit !== null && (
                  <button
                    type="button"
                    onClick={() => submitValue(String(marketUnit))}
                    className="arena-btn-cyan px-2.5 py-1 text-[11px] cursor-pointer"
                  >
                    Use Market ({formatUsd(marketUnit)})
                  </button>
                )}
              </div>
            )}

            {error && <div className="text-xs font-semibold text-[#9e2a1e]">{error}</div>}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="arena-btn-secondary px-3.5 py-1.5 text-xs cursor-pointer"
            >
              CANCEL
            </button>
            <button
              type="button"
              disabled={uploadingArt || uploadingBackArt}
              onClick={() => submitValue(input)}
              className="arena-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              {isProxy
                ? proxyKind === 'custom-art'
                  ? 'ADD CUSTOM-ART PROXY'
                  : 'ADD OFFICIAL-ART PROXY'
                : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
