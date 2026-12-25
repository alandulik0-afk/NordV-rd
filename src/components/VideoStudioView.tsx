import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FastForward,
  Film,
  ImagePlus,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  UploadCloud,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import type {
  HostedVideo,
  SceneMotion,
  VideoPalette,
  VideoScene,
  VideoStoryboard,
  VideoStyleId,
} from '../types';
import { AGENCY_IMAGE, HERO_IMAGE } from '../data/templates';

interface VideoStudioViewProps {
  videos: HostedVideo[];
  onVideoSaved: (video: HostedVideo) => void;
  onVideoDeleted: (id: string) => Promise<void>;
  onEmbedInSite: (video: HostedVideo) => void;
}

const STYLE_PRESETS: Array<{ id: VideoStyleId; label: string; palette: VideoPalette }> = [
  {
    id: 'nordic',
    label: 'Nordisk ljus',
    palette: {
      bgPrimary: '#F8F9FA',
      bgSecondary: '#E5E7EB',
      textPrimary: '#111827',
      textMuted: '#4B5563',
      accent: '#1D4ED8',
    },
  },
  {
    id: 'editorial_dark',
    label: 'Redaktionell mörk',
    palette: {
      bgPrimary: '#0F172A',
      bgSecondary: '#1E293B',
      textPrimary: '#F8FAFC',
      textMuted: '#CBD5E1',
      accent: '#60A5FA',
    },
  },
  {
    id: 'architect',
    label: 'Varm sten',
    palette: {
      bgPrimary: '#F5F3EF',
      bgSecondary: '#E2DDD4',
      textPrimary: '#1C1917',
      textMuted: '#57534E',
      accent: '#292524',
    },
  },
  {
    id: 'cobalt_studio',
    label: 'Koboltstudio',
    palette: {
      bgPrimary: '#0B1E4A',
      bgSecondary: '#1E3A8A',
      textPrimary: '#FFFFFF',
      textMuted: '#DBEAFE',
      accent: '#93C5FD',
    },
  },
];

const INITIAL_STORYBOARD: VideoStoryboard = {
  title: 'NordVärd — Lanseringsfilm',
  style: 'editorial_dark',
  aspectRatio: '16:9',
  palette: STYLE_PRESETS[1].palette,
  scenes: [
    {
      id: 'init-1',
      kicker: 'NordVärd',
      headline: 'Publicera din webbsida gratis',
      subtitle: 'Från idé till egen delbar adress på under en minut.',
      durationSec: 4,
      motion: 'zoom-in',
      layout: 'editorial-left',
      backgroundImage: HERO_IMAGE,
    },
    {
      id: 'init-2',
      kicker: 'AI-regisserad film',
      headline: 'Skapa video direkt i webbläsaren',
      subtitle: 'Beskriv ditt budskap och exportera skarpa scener med ett klick.',
      durationSec: 4.5,
      motion: 'pan-right',
      layout: 'minimal-bottom',
      backgroundImage: AGENCY_IMAGE,
    },
    {
      id: 'init-3',
      kicker: 'Börja idag',
      headline: 'Allt du behöver på ett ställe',
      subtitle: 'Bygg, hosta och visa upp dina projekt utan kostnad.',
      durationSec: 4,
      motion: 'zoom-out',
      layout: 'centered',
    },
  ],
};

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = words[0];
  for (let i = 1; i < words.length; i++) {
    const test = `${line} ${words[i]}`;
    if (ctx.measureText(test).width <= maxWidth) {
      line = test;
    } else {
      lines.push(line);
      line = words[i];
    }
  }
  lines.push(line);
  return lines;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  motion: SceneMotion,
  progress: number
) {
  const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const canvasRatio = w / h;
  let drawW = w;
  let drawH = h;
  if (imgRatio > canvasRatio) {
    drawH = h;
    drawW = h * imgRatio;
  } else {
    drawW = w;
    drawH = w / imgRatio;
  }

  let scale = 1.06;
  let offsetX = 0;
  let offsetY = 0;
  if (motion === 'zoom-in') {
    scale = 1.0 + progress * 0.12;
  } else if (motion === 'zoom-out') {
    scale = 1.14 - progress * 0.12;
  } else if (motion === 'pan-left') {
    scale = 1.12;
    offsetX = (0.5 - progress) * w * 0.08;
  } else if (motion === 'pan-right') {
    scale = 1.12;
    offsetX = (progress - 0.5) * w * 0.08;
  } else {
    scale = 1.08 + Math.sin(progress * Math.PI) * 0.04;
    offsetY = (0.5 - progress) * h * 0.05;
  }

  const finalW = drawW * scale;
  const finalH = drawH * scale;
  const dx = (w - finalW) / 2 + offsetX;
  const dy = (h - finalH) / 2 + offsetY;
  ctx.drawImage(img, dx, dy, finalW, finalH);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function VideoStudioView({
  videos,
  onVideoSaved,
  onVideoDeleted,
  onEmbedInSite,
}: VideoStudioViewProps) {
  const [studioMode, setStudioMode] = useState<'omni' | 'motion'>('motion');

  // Shared status
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // ── Mode 1: Real AI Video Generation (gemini-omni-1.2-flash) ──────────────
  const [omniTitle, setOmniTitle] = useState('');
  const [omniPrompt, setOmniPrompt] = useState('');
  const [omniRatio, setOmniRatio] = useState<'16:9' | '9:16'>('16:9');
  const [omniDuration, setOmniDuration] = useState<'5s' | '8s' | '10s' | '12s' | '15s'>('15s');
  const [omniResolution, setOmniResolution] = useState<'360p' | '720p' | '1080p'>('720p');
  const [omniImage, setOmniImage] = useState<{ dataUrl: string; mimeType: string; name: string } | null>(null);
  const [isGeneratingOmni, setIsGeneratingOmni] = useState(false);
  const [latestOmniVideo, setLatestOmniVideo] = useState<HostedVideo | null>(null);
  const [extendPrompt, setExtendPrompt] = useState('');
  const [extendingVideoId, setExtendingVideoId] = useState<string | null>(null);

  // Video Stitcher (merge 2+ clips into 1 min+ film client-side)
  const [selectedMergeIds, setSelectedMergeIds] = useState<string[]>([]);
  const [mergeTitle, setMergeTitle] = useState('');
  const [isMerging, setIsMerging] = useState(false);
  const [mergeProgress, setMergeProgress] = useState(0);

  // ── Mode 2: Fast Browser Motion Video Creator ──────────────────────────────
  const [storyboard, setStoryboard] = useState<VideoStoryboard>(INITIAL_STORYBOARD);
  const [prompt, setPrompt] = useState('');
  const [targetDuration, setTargetDuration] = useState(60);
  const [isGenerating, setIsGenerating] = useState(false);
  const [withAudio, setWithAudio] = useState(true);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [recordProgress, setRecordProgress] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<{ blob: Blob; url: string; mime: string } | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | null>(null);
  const playStartRef = useRef<number>(0);
  const timeOffsetRef = useRef<number>(0);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);

  const canvasSize = useMemo(
    () => (storyboard.aspectRatio === '9:16' ? { w: 720, h: 1280 } : { w: 1280, h: 720 }),
    [storyboard.aspectRatio]
  );

  const totalDuration = useMemo(
    () => Math.max(1, storyboard.scenes.reduce((acc, s) => acc + s.durationSec, 0)),
    [storyboard.scenes]
  );

  const handleOmniImageSelect = (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Välj en PNG-, JPEG- eller WebP-bild.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError('Bilden får vara max 8 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setOmniImage({ dataUrl: reader.result, mimeType: file.type, name: file.name });
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleGenerateOmniVideo = async () => {
    if (omniPrompt.trim().length < 5) {
      setError('Beskriv videon du vill generera med minst några ord.');
      return;
    }
    setError(null);
    setNotice(null);
    setIsGeneratingOmni(true);
    try {
      const res = await fetch('/api/ai/generate-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: omniTitle.trim() || undefined,
          prompt: omniPrompt.trim(),
          aspectRatio: omniRatio,
          duration: omniDuration,
          resolution: omniResolution,
          imageBase64: omniImage?.dataUrl,
          imageMimeType: omniImage?.mimeType,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte generera AI-videon.');
      }
      setLatestOmniVideo(data.video);
      onVideoSaved(data.video);
      setNotice(`Din AI-video "${data.video.title}" är färdig och sparad!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ett fel uppstod vid videogenerering.');
    } finally {
      setIsGeneratingOmni(false);
    }
  };

  const handleExtendOmniVideo = async (video: HostedVideo) => {
    const remaining = 30 - video.durationSec;
    if (!video.interactionId || remaining < 3) {
      setError('Den här videon kan inte förlängas mer med AI (max 30 sek per klipp). Sammanfoga flera klipp nedan för 1 min+.');
      return;
    }
    const addSec = Math.min(10, remaining);
    setError(null);
    setNotice(null);
    setExtendingVideoId(video.id);
    try {
      const res = await fetch('/api/ai/extend-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: video.id,
          prompt: extendPrompt.trim() || undefined,
          extendSeconds: addSec,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte förlänga AI-videon.');
      }
      setLatestOmniVideo(data.video);
      onVideoSaved(data.video);
      setExtendPrompt('');
      setNotice(`Videon förlängdes med +${addSec}s till ${data.video.durationSec}s och sparades!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ett fel uppstod vid förlängning.');
    } finally {
      setExtendingVideoId(null);
    }
  };

  const selectedMergeVideos = useMemo(
    () =>
      selectedMergeIds
        .map((id) => videos.find((v) => v.id === id))
        .filter((v): v is HostedVideo => Boolean(v)),
    [selectedMergeIds, videos]
  );

  const totalMergeDuration = useMemo(
    () => selectedMergeVideos.reduce((acc, v) => acc + v.durationSec, 0),
    [selectedMergeVideos]
  );

  const toggleMergeSelection = (id: string) => {
    setSelectedMergeIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleMergeVideos = async () => {
    if (selectedMergeVideos.length < 2) {
      setError('Välj minst två sparade videor för att sammanfoga dem.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setError('Din webbläsare stöder inte videosammanfogning via MediaRecorder.');
      return;
    }

    setError(null);
    setNotice(null);
    setIsMerging(true);
    setMergeProgress(0);

    const firstRatio = selectedMergeVideos[0].aspectRatio;
    const width = firstRatio === '9:16' ? 720 : 1280;
    const height = firstRatio === '9:16' ? 1280 : 720;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setIsMerging(false);
      setError('Kunde inte starta videoyta för sammanfogning.');
      return;
    }

    const canvasStream = canvas.captureStream(30);
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

    let audioCtx: AudioContext | null = null;
    let audioDest: MediaStreamAudioDestinationNode | null = null;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new AudioCtx();
      await audioCtx.resume().catch(() => undefined);
      audioDest = audioCtx.createMediaStreamDestination();
      tracks.push(...audioDest.stream.getAudioTracks());
    } catch {
      audioCtx = null;
      audioDest = null;
    }

    const combinedStream = new MediaStream(tracks);
    const mimeCandidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4',
    ];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

    const targetBps =
      totalMergeDuration > 90 ? 1_500_000 : totalMergeDuration > 35 ? 2_200_000 : 3_200_000;
    const recorder = new MediaRecorder(combinedStream, {
      mimeType,
      videoBitsPerSecond: targetBps,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    const donePromise = new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        const cleanMime = mimeType.includes('mp4') ? 'video/mp4' : 'video/webm';
        resolve(new Blob(chunks, { type: cleanMime }));
      };
    });

    try {
      recorder.start(150);
      let elapsedBefore = 0;

      for (let i = 0; i < selectedMergeVideos.length; i++) {
        const clip = selectedMergeVideos[i];
        await new Promise<void>((resolve, reject) => {
          const videoEl = document.createElement('video');
          videoEl.crossOrigin = 'anonymous';
          videoEl.src = clip.url;
          videoEl.playsInline = true;
          videoEl.preload = 'auto';
          let rafId = 0;
          let finished = false;
          let audioNode: MediaElementAudioSourceNode | null = null;

          const cleanup = () => {
            if (rafId) cancelAnimationFrame(rafId);
            videoEl.pause();
            videoEl.removeAttribute('src');
            videoEl.load();
            if (audioNode) {
              try {
                audioNode.disconnect();
              } catch {
                // ignore
              }
            }
          };

          const drawLoop = () => {
            if (finished) return;
            ctx.fillStyle = '#020617';
            ctx.fillRect(0, 0, width, height);
            if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
              const scale = Math.min(width / videoEl.videoWidth, height / videoEl.videoHeight);
              const dw = videoEl.videoWidth * scale;
              const dh = videoEl.videoHeight * scale;
              ctx.drawImage(videoEl, (width - dw) / 2, (height - dh) / 2, dw, dh);
            }
            const clipDur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : clip.durationSec;
            const totalDone = elapsedBefore + Math.min(videoEl.currentTime, clipDur);
            setMergeProgress(
              Math.min(99, Math.round((totalDone / Math.max(1, totalMergeDuration)) * 100))
            );
            rafId = requestAnimationFrame(drawLoop);
          };

          videoEl.onloadedmetadata = async () => {
            try {
              if (audioCtx && audioDest) {
                audioNode = audioCtx.createMediaElementSource(videoEl);
                audioNode.connect(audioDest);
              }
              await videoEl.play();
              rafId = requestAnimationFrame(drawLoop);
            } catch {
              finished = true;
              cleanup();
              reject(new Error(`Kunde inte spela upp "${clip.title}" vid sammanfogning.`));
            }
          };

          videoEl.onended = () => {
            if (finished) return;
            finished = true;
            const actualDur =
              Number.isFinite(videoEl.duration) && videoEl.duration > 0
                ? videoEl.duration
                : clip.durationSec;
            elapsedBefore += actualDur;
            cleanup();
            resolve();
          };

          videoEl.onerror = () => {
            if (finished) return;
            finished = true;
            cleanup();
            reject(new Error(`Kunde inte läsa videoklippet "${clip.title}".`));
          };
        });
      }

      recorder.stop();
      if (audioCtx) {
        audioCtx.close().catch(() => undefined);
      }
      const blob = await donePromise;
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('Kunde inte läsa den sammanfogade videofilen.'));
        reader.readAsDataURL(blob);
      });

      const finalTitle =
        mergeTitle.trim() ||
        `Långfilm (${selectedMergeVideos.length} klipp · ${formatDuration(totalMergeDuration)})`;

      const res = await fetch('/api/videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: finalTitle.slice(0, 100),
          prompt: `Sammanfogad av ${selectedMergeVideos.length} klipp`,
          aspectRatio: firstRatio,
          durationSec: Math.round(totalMergeDuration),
          style: selectedMergeVideos[0].style || 'nordic',
          mimeType: blob.type || 'video/webm',
          dataBase64: base64,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte spara den sammanfogade videon.');
      }
      onVideoSaved(data.video);
      setLatestOmniVideo(data.video);
      setSelectedMergeIds([]);
      setMergeTitle('');
      setMergeProgress(100);
      setNotice(`Klar! Din film "${data.video.title}" (${formatDuration(data.video.durationSec)}) sparades i biblioteket.`);
    } catch (err) {
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // ignore
      }
      if (audioCtx) {
        audioCtx.close().catch(() => undefined);
      }
      setError(err instanceof Error ? err.message : 'Sammanfogningen misslyckades.');
    } finally {
      setIsMerging(false);
    }
  };

  // Preload scene background images
  useEffect(() => {
    if (studioMode !== 'motion') return;
    storyboard.scenes.forEach((scene) => {
      const src = scene.backgroundImage;
      if (!src || imageCacheRef.current.has(src)) return;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        imageCacheRef.current.set(src, img);
        renderFrame(currentTime);
      };
      img.src = src;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storyboard.scenes, studioMode]);

  const renderFrame = useCallback(
    (timeSec: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { w, h } = canvasSize;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const clampedTime = Math.max(0, Math.min(totalDuration, timeSec));
      let elapsed = 0;
      let activeIndex = storyboard.scenes.length - 1;
      let sceneTime = 0;

      for (let i = 0; i < storyboard.scenes.length; i++) {
        const d = storyboard.scenes[i].durationSec;
        if (clampedTime < elapsed + d || i === storyboard.scenes.length - 1) {
          activeIndex = i;
          sceneTime = clampedTime - elapsed;
          break;
        }
        elapsed += d;
      }

      const scene = storyboard.scenes[activeIndex];
      if (!scene) return;

      const p = Math.max(0, Math.min(1, sceneTime / Math.max(0.1, scene.durationSec)));
      const { palette } = storyboard;

      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, palette.bgPrimary);
      grad.addColorStop(1, palette.bgSecondary);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const cachedImg = scene.backgroundImage
        ? imageCacheRef.current.get(scene.backgroundImage)
        : undefined;
      const hasPhoto = Boolean(cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0);

      if (hasPhoto && cachedImg) {
        drawCoverImage(ctx, cachedImg, w, h, scene.motion, p);
        const scrim = ctx.createLinearGradient(0, 0, 0, h);
        scrim.addColorStop(0, 'rgba(15, 23, 42, 0.35)');
        scrim.addColorStop(0.5, 'rgba(15, 23, 42, 0.55)');
        scrim.addColorStop(1, 'rgba(15, 23, 42, 0.82)');
        ctx.fillStyle = scrim;
        ctx.fillRect(0, 0, w, h);
      } else {
        ctx.save();
        ctx.globalAlpha = 0.08;
        ctx.strokeStyle = palette.textPrimary;
        ctx.lineWidth = 1;
        const step = w > h ? 120 : 90;
        const driftX = p * 28;
        for (let x = -step; x < w + step; x += step) {
          ctx.beginPath();
          ctx.moveTo(x + driftX, 0);
          ctx.lineTo(x + driftX, h);
          ctx.stroke();
        }
        ctx.restore();

        ctx.save();
        ctx.globalAlpha = 0.14;
        const cx = w * (0.25 + p * 0.45);
        const cy = h * 0.3;
        const rad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.55);
        rad.addColorStop(0, palette.accent);
        rad.addColorStop(1, 'transparent');
        ctx.fillStyle = rad;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      const fadeIn = easeOutCubic(sceneTime / 0.55);
      const fadeOut =
        scene.durationSec - sceneTime < 0.45
          ? Math.max(0, (scene.durationSec - sceneTime) / 0.45)
          : 1;
      const opacity = Math.min(fadeIn, fadeOut);
      const slideY = (1 - fadeIn) * 28;

      const textMain = hasPhoto ? '#FFFFFF' : palette.textPrimary;
      const textSub = hasPhoto ? 'rgba(248, 250, 252, 0.88)' : palette.textMuted;
      const accentColor = hasPhoto ? '#93C5FD' : palette.accent;

      const padX = w > h ? 96 : 64;
      const maxTextW = w - padX * 2;
      const isCentered = scene.layout === 'centered';
      const isBottom = scene.layout === 'minimal-bottom';

      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.textAlign = isCentered ? 'center' : 'left';
      const anchorX = isCentered ? w / 2 : padX;

      const kickerSize = w > h ? 22 : 20;
      const headSize = w > h ? 68 : 54;
      const subSize = w > h ? 28 : 25;

      ctx.font = `700 ${headSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
      const headLines = wrapText(ctx, scene.headline, maxTextW * (isCentered ? 0.9 : 0.88));
      const headLineHeight = headSize * 1.12;

      ctx.font = `400 ${subSize}px "DM Sans", system-ui, sans-serif`;
      const subLines = wrapText(ctx, scene.subtitle, maxTextW * (isCentered ? 0.78 : 0.74));
      const subLineHeight = subSize * 1.45;

      const blockHeight =
        kickerSize + 20 + headLines.length * headLineHeight + 22 + subLines.length * subLineHeight;
      let cursorY = isBottom
        ? h - padX * 0.95 - blockHeight + slideY
        : (h - blockHeight) / 2 + slideY;

      ctx.fillStyle = accentColor;
      const ruleW = 48;
      ctx.fillRect(isCentered ? w / 2 - ruleW / 2 : anchorX, cursorY - 26, ruleW, 3);

      ctx.font = `600 ${kickerSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
      ctx.fillStyle = accentColor;
      ctx.fillText(scene.kicker, anchorX, cursorY);
      cursorY += kickerSize + 36;

      ctx.font = `700 ${headSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
      ctx.fillStyle = textMain;
      headLines.forEach((line, idx) => {
        ctx.fillText(line, anchorX, cursorY + idx * headLineHeight);
      });
      cursorY += headLines.length * headLineHeight + 12;

      ctx.font = `400 ${subSize}px "DM Sans", system-ui, sans-serif`;
      ctx.fillStyle = textSub;
      subLines.forEach((line, idx) => {
        ctx.fillText(line, anchorX, cursorY + idx * subLineHeight);
      });

      ctx.restore();

      const overallProgress = clampedTime / totalDuration;
      ctx.fillStyle = hasPhoto ? 'rgba(255,255,255,0.22)' : 'rgba(17,24,39,0.12)';
      ctx.fillRect(0, h - 6, w, 6);
      ctx.fillStyle = accentColor;
      ctx.fillRect(0, h - 6, w * overallProgress, 6);

      ctx.save();
      ctx.font = '500 18px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillStyle = hasPhoto ? 'rgba(255,255,255,0.72)' : palette.textMuted;
      ctx.fillText(
        `${String(activeIndex + 1).padStart(2, '0')} / ${String(storyboard.scenes.length).padStart(2, '0')}`,
        w - padX * 0.65,
        w > h ? 52 : 60
      );
      ctx.restore();
    },
    [canvasSize, storyboard, totalDuration]
  );

  useEffect(() => {
    if (studioMode === 'motion') renderFrame(currentTime);
  }, [renderFrame, currentTime, studioMode]);

  useEffect(() => {
    if (studioMode !== 'motion' || typeof document === 'undefined' || !('fonts' in document)) return;
    let active = true;
    document.fonts.ready.then(() => {
      if (active) renderFrame(currentTime);
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studioMode]);

  useEffect(() => {
    if (!isPlaying || isRecording || studioMode !== 'motion') return;
    playStartRef.current = performance.now();
    timeOffsetRef.current = currentTime >= totalDuration ? 0 : currentTime;

    const tick = (now: number) => {
      const next = timeOffsetRef.current + (now - playStartRef.current) / 1000;
      if (next >= totalDuration) {
        setCurrentTime(totalDuration);
        setIsPlaying(false);
        return;
      }
      setCurrentTime(next);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, isRecording, totalDuration, studioMode]);

  const handleGenerateStoryboard = async () => {
    if (prompt.trim().length < 5) {
      setError('Beskriv videoidén med minst några ord.');
      return;
    }
    setError(null);
    setNotice(null);
    setIsPlaying(false);
    setIsGenerating(true);
    try {
      const res = await fetch('/api/ai/generate-storyboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          style: storyboard.style,
          aspectRatio: storyboard.aspectRatio,
          targetDuration,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte skapa filmplan med AI.');
      }
      setStoryboard(data.storyboard);
      setCurrentTime(0);
      setRecordedBlob(null);
      setNotice('AI har skapat en ny filmplan. Spela upp, justera scenerna eller exportera videon.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ett fel uppstod.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleStyleChange = (styleId: VideoStyleId) => {
    const preset = STYLE_PRESETS.find((s) => s.id === styleId);
    if (!preset) return;
    setStoryboard((prev) => ({ ...prev, style: styleId, palette: preset.palette }));
  };

  const handleUpdateScene = (id: string, patch: Partial<VideoScene>) => {
    setStoryboard((prev) => ({
      ...prev,
      scenes: prev.scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
  };

  const handleAddScene = () => {
    setStoryboard((prev) => ({
      ...prev,
      scenes: [
        ...prev.scenes,
        {
          id: `scene-${Date.now()}`,
          kicker: 'Ny scen',
          headline: 'Skriv din rubrik här',
          subtitle: 'Lägg till en kort beskrivande rad.',
          durationSec: 4,
          motion: 'zoom-in',
          layout: 'centered',
        },
      ],
    }));
  };

  const handleRemoveScene = (id: string) => {
    if (storyboard.scenes.length <= 1) return;
    setStoryboard((prev) => ({
      ...prev,
      scenes: prev.scenes.filter((s) => s.id !== id),
    }));
    setCurrentTime(0);
  };

  const handleSceneImageUpload = (sceneId: string, file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        handleUpdateScene(sceneId, { backgroundImage: reader.result });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRecordAndExport = async () => {
    const canvas = canvasRef.current;
    if (!canvas || typeof MediaRecorder === 'undefined') {
      setError('Din webbläsare stöder inte videoinspelning via MediaRecorder.');
      return;
    }

    setError(null);
    setNotice(null);
    setIsPlaying(false);
    setIsRecording(true);
    setRecordProgress(0);
    setCurrentTime(0);

    if (recordedBlob?.url) {
      URL.revokeObjectURL(recordedBlob.url);
      setRecordedBlob(null);
    }

    let stopAudio: (() => void) | null = null;
    let recorder: MediaRecorder | null = null;
    try {
      const canvasStream = canvas.captureStream(30);
      const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

      if (withAudio) {
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const audioCtx = new AudioCtx();
          await audioCtx.resume().catch(() => undefined);
          audioCtxRef.current = audioCtx;
          const dest = audioCtx.createMediaStreamDestination();
          const masterGain = audioCtx.createGain();
          masterGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
          masterGain.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 1.2);
          masterGain.gain.setValueAtTime(
            0.08,
            audioCtx.currentTime + Math.max(1.5, totalDuration - 1.2)
          );
          masterGain.gain.exponentialRampToValueAtTime(
            0.0001,
            audioCtx.currentTime + totalDuration
          );
          masterGain.connect(dest);

          const freqs = [196, 246.94, 293.66, 392];
          const oscs = freqs.map((f) => {
            const osc = audioCtx.createOscillator();
            osc.type = 'sine';
            osc.frequency.value = f;
            osc.connect(masterGain);
            osc.start();
            return osc;
          });

          tracks.push(...dest.stream.getAudioTracks());
          stopAudio = () => {
            oscs.forEach((o) => {
              try {
                o.stop();
              } catch {
                // ignore
              }
            });
            audioCtx.close().catch(() => undefined);
            audioCtxRef.current = null;
          };
        } catch {
          // Proceed silently without audio
        }
      }

      const combinedStream = new MediaStream(tracks);
      const mimeCandidates = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
        'video/mp4',
      ];
      const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const videoBps = totalDuration > 90 ? 1_500_000 : totalDuration > 30 ? 2_200_000 : 3_500_000;

      try {
        recorder = mimeType
          ? new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: videoBps })
          : new MediaRecorder(combinedStream, { videoBitsPerSecond: videoBps });
      } catch {
        recorder = new MediaRecorder(combinedStream);
      }

      const chosenMime = recorder.mimeType || mimeType || 'video/webm';
      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      const donePromise = new Promise<Blob>((resolve) => {
        if (!recorder) {
          resolve(new Blob([], { type: 'video/webm' }));
          return;
        }
        recorder.onstop = () => {
          const cleanMime = chosenMime.includes('mp4') ? 'video/mp4' : 'video/webm';
          resolve(new Blob(chunks, { type: cleanMime }));
        };
      });

      recorder.start(100);
      const startMs = performance.now();

      await new Promise<void>((resolve) => {
        const step = (now: number) => {
          const t = (now - startMs) / 1000;
          renderFrame(t);
          setCurrentTime(Math.min(totalDuration, t));
          setRecordProgress(Math.min(100, Math.round((t / totalDuration) * 100)));
          if (t >= totalDuration) {
            resolve();
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

      recorder.stop();
      if (stopAudio) {
        stopAudio();
        stopAudio = null;
      }
      const blob = await donePromise;
      if (blob.size === 0) {
        throw new Error('Ingen videodata spelades in. Testa att stänga av ljud eller ladda om sidan.');
      }
      const url = URL.createObjectURL(blob);
      setRecordedBlob({ blob, url, mime: blob.type || 'video/webm' });
      setRecordProgress(100);
      setNotice('Videon är färdig! Du kan nu ladda ner den eller spara den i NordVärd.');
    } catch (err) {
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      if (stopAudio) stopAudio();
      setError(
        err instanceof Error
          ? err.message
          : 'Kunde inte spela in videon i den här webbläsaren.'
      );
    } finally {
      setIsRecording(false);
    }
  };

  const handleSaveToServer = async () => {
    if (!recordedBlob) return;
    setIsUploading(true);
    setError(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('Kunde inte läsa videofilen.'));
        reader.readAsDataURL(recordedBlob.blob);
      });

      const res = await fetch('/api/videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: storyboard.title || 'Ny AI-video',
          prompt: prompt.trim(),
          aspectRatio: storyboard.aspectRatio,
          durationSec: Math.round(totalDuration),
          style: storyboard.style,
          mimeType: recordedBlob.mime,
          dataBase64: base64,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte spara videon på servern.');
      }
      onVideoSaved(data.video);
      setNotice(`Videon "${data.video.title}" sparades och kan nu bäddas in på dina webbsidor.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Uppladdning misslyckades.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleCopyEmbed = async (video: HostedVideo) => {
    const code = `<video src="${window.location.origin}${video.url}" controls playsinline style="width:100%;border-radius:10px;"></video>`;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(video.id);
      setTimeout(() => setCopiedId((c) => (c === video.id ? null : c)), 2000);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-10 pb-24 space-y-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-5">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">
            AI-videostudio
          </h1>
          <p className="mt-1.5 text-[15px] text-slate-600 max-w-2xl">
            Skapa verklig AI-genererad film från text eller bild med Omni Flash — eller regissera
            snabba presentationsvideor med rörlig typografi direkt i webbläsaren.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
          <button
            type="button"
            onClick={() => {
              setStudioMode('omni');
              setError(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              studioMode === 'omni'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            AI-film (Omni Flash)
          </button>
          <button
            type="button"
            onClick={() => {
              setStudioMode('motion');
              setError(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              studioMode === 'motion'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Rörelsevideo (Snabb)
          </button>
        </div>
      </div>

      {(error || notice) && (
        <div
          className={`px-4 py-3 text-sm rounded-lg border flex flex-wrap items-center justify-between gap-3 ${
            error
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}
        >
          <span>{error || notice}</span>
          {error && studioMode === 'omni' && error.includes('Paid Tier') && (
            <button
              type="button"
              onClick={() => {
                setStudioMode('motion');
                setError(null);
              }}
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              Byt till Rörelsevideo (Snabb)
            </button>
          )}
        </div>
      )}

      {/* ── MODE 1: Real AI Video Generation (gemini-omni-1.2-flash) ───────── */}
      {studioMode === 'omni' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Videotitel (valfritt)
              </label>
              <input
                type="text"
                value={omniTitle}
                onChange={(e) => setOmniTitle(e.target.value)}
                placeholder="T.ex. Morgonljus över Stockholm"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Beskriv filmen i detalj
              </label>
              <textarea
                value={omniPrompt}
                onChange={(e) => setOmniPrompt(e.target.value)}
                rows={4}
                placeholder="T.ex. En filmisk drönarvy i soluppgång över ett svenskt skärgårdslandskap med lugnt vatten, mjuka skuggor och varmt gyllene ljus..."
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8] resize-none"
              />
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Startbild att animera (valfritt)
              </span>
              {omniImage ? (
                <div className="flex items-center gap-3 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                  <img
                    src={omniImage.dataUrl}
                    alt="Vald startbild"
                    className="w-16 h-12 object-cover rounded border border-slate-200"
                  />
                  <div className="flex-1 min-w-0 text-xs text-slate-700 truncate">
                    {omniImage.name}
                  </div>
                  <button
                    type="button"
                    onClick={() => setOmniImage(null)}
                    className="p-1.5 text-slate-500 hover:text-red-600 cursor-pointer"
                    title="Ta bort bild"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <label className="flex items-center justify-center gap-2 px-4 py-3 text-xs font-medium text-slate-700 bg-slate-50 border border-dashed border-slate-300 hover:border-slate-400 rounded-lg cursor-pointer">
                  <ImagePlus className="w-4 h-4 text-slate-500" />
                  Ladda upp PNG, JPEG eller WebP
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => handleOmniImageSelect(e.target.files?.[0])}
                    className="hidden"
                  />
                </label>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Format</label>
                <select
                  value={omniRatio}
                  onChange={(e) => setOmniRatio(e.target.value as '16:9' | '9:16')}
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                >
                  <option value="16:9">16:9</option>
                  <option value="9:16">9:16</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Längd</label>
                <select
                  value={omniDuration}
                  onChange={(e) =>
                    setOmniDuration(e.target.value as '5s' | '8s' | '10s' | '12s' | '15s')
                  }
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                >
                  <option value="5s">5 sek</option>
                  <option value="8s">8 sek</option>
                  <option value="10s">10 sek</option>
                  <option value="12s">12 sek</option>
                  <option value="15s">15 sek</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Upplösning</label>
                <select
                  value={omniResolution}
                  onChange={(e) => setOmniResolution(e.target.value as '360p' | '720p' | '1080p')}
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                >
                  <option value="360p">360p</option>
                  <option value="720p">720p</option>
                  <option value="1080p">1080p</option>
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGenerateOmniVideo}
              disabled={isGeneratingOmni || Boolean(extendingVideoId)}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60"
            >
              {isGeneratingOmni ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Genererar AI-video (kan ta 30–120 sek)...
                </>
              ) : (
                <>
                  <Film className="w-4 h-4" />
                  Generera AI-video
                </>
              )}
            </button>

            <p className="text-xs leading-relaxed text-slate-500">
              Ett enskilt AI-klipp blir upp till <strong className="text-slate-700">15 sek</strong>{' '}
              och kan förlängas till <strong className="text-slate-700">30 sek</strong>. För{' '}
              <strong className="text-slate-700">1 min eller längre</strong>: välj flera klipp i
              biblioteket nedan och klicka på <strong className="text-slate-700">Sammanfoga</strong>,
              eller använd <strong className="text-slate-700">Rörelsevideo (Snabb)</strong> upp till
              3 min.
            </p>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Förhandsgranskning
              </h2>
              {latestOmniVideo && (
                <span className="text-xs font-mono text-slate-500">
                  {latestOmniVideo.aspectRatio} · {latestOmniVideo.durationSec}s
                </span>
              )}
            </div>

            {isGeneratingOmni ? (
              <div className="aspect-video rounded-lg bg-slate-950 flex flex-col items-center justify-center text-white gap-3 p-6 text-center">
                <Loader2 className="w-7 h-7 animate-spin text-[#60A5FA]" />
                <div className="text-sm font-medium">Renderar din film med Omni Flash...</div>
                <p className="text-xs text-slate-400 max-w-sm">
                  Låt sidan vara öppen medan videon skapas och sparas i ditt bibliotek.
                </p>
              </div>
            ) : latestOmniVideo ? (
              <div className="space-y-4">
                <video
                  src={latestOmniVideo.url}
                  controls
                  playsInline
                  autoPlay
                  className="w-full aspect-video rounded-lg bg-slate-950 object-contain"
                />
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="text-sm font-medium text-slate-900">
                    {latestOmniVideo.title}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={latestOmniVideo.url}
                      download={`${latestOmniVideo.id}.${latestOmniVideo.mimeType.includes('webm') ? 'webm' : 'mp4'}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Ladda ner
                    </a>
                    <button
                      type="button"
                      onClick={() => onEmbedInSite(latestOmniVideo)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                    >
                      Infoga i webbsida
                    </button>
                  </div>
                </div>

                {latestOmniVideo.interactionId && latestOmniVideo.durationSec < 28 && (
                  <div className="pt-3 border-t border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between text-xs text-slate-600">
                      <span className="font-medium text-slate-800">
                        Förläng klippet (+{Math.min(10, 30 - latestOmniVideo.durationSec)} sek)
                      </span>
                      <span className="tabular-nums">
                        Nu {formatDuration(latestOmniVideo.durationSec)} / max 30s
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={extendPrompt}
                        onChange={(e) => setExtendPrompt(e.target.value)}
                        placeholder="Valfritt: vad ska hända härnäst i scenen?"
                        className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                      <button
                        type="button"
                        onClick={() => handleExtendOmniVideo(latestOmniVideo)}
                        disabled={extendingVideoId === latestOmniVideo.id || isGeneratingOmni}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
                      >
                        {extendingVideoId === latestOmniVideo.id ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Förlänger...
                          </>
                        ) : (
                          <>
                            <FastForward className="w-3.5 h-3.5" />
                            Förläng +{Math.min(10, 30 - latestOmniVideo.durationSec)}s
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="aspect-video rounded-lg bg-slate-50 border border-slate-200 flex flex-col items-center justify-center p-8 text-center">
                <Film className="w-8 h-8 text-slate-400 mb-3" />
                <div className="text-sm font-medium text-slate-900">
                  Klar att generera AI-video
                </div>
                <p className="mt-1.5 text-xs text-slate-600 max-w-sm">
                  Beskriv scenen till vänster och klicka på{' '}
                  <strong className="font-medium text-slate-900">Generera AI-video</strong>. Färdiga
                  filmer sparas direkt i biblioteket nedan.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ── MODE 2: Fast Browser Motion Video Creator ─────────────────────── */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <label className="block text-sm font-semibold text-slate-900">
                Regissera filmplan med AI
              </label>
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                placeholder="T.ex. Lanseringsvideo för ett svenskt kafferosteri i Göteborg..."
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8] resize-none"
              />

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Format</label>
                  <div className="inline-flex w-full p-1 bg-slate-100 rounded-md">
                    {(['16:9', '9:16'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setStoryboard((prev) => ({ ...prev, aspectRatio: r }))}
                        className={`flex-1 py-1 text-xs font-medium rounded cursor-pointer ${
                          storyboard.aspectRatio === r
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1 tabular-nums">
                    Mållängd ({formatDuration(targetDuration)} · {targetDuration}s)
                  </label>
                  <input
                    type="range"
                    min={15}
                    max={180}
                    step={5}
                    value={targetDuration}
                    onChange={(e) => setTargetDuration(Number(e.target.value))}
                    className="w-full accent-[#1D4ED8] mt-2"
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {[60, 90, 120, 180].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setTargetDuration(sec)}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md border cursor-pointer tabular-nums ${
                      targetDuration === sec
                        ? 'border-[#1D4ED8] bg-blue-50 text-[#1E3A8A]'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {formatDuration(sec)}
                  </button>
                ))}
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-600 mb-1.5">Färgtema</span>
                <div className="grid grid-cols-2 gap-2">
                  {STYLE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleStyleChange(preset.id)}
                      className={`px-3 py-2 text-xs font-medium rounded-md border text-left cursor-pointer ${
                        storyboard.style === preset.id
                          ? 'border-[#1D4ED8] bg-blue-50 text-[#1E3A8A]'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={handleGenerateStoryboard}
                disabled={isGenerating}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
              >
                {isGenerating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Skapar filmplan...
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4" />
                    Skapa filmplan med AI
                  </>
                )}
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Scener ({storyboard.scenes.length}) ·{' '}
                  <span className="tabular-nums font-normal text-slate-500">
                    {totalDuration.toFixed(1)} s
                  </span>
                </h2>
                <button
                  type="button"
                  onClick={handleAddScene}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Lägg till scen
                </button>
              </div>

              <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                {storyboard.scenes.map((scene, idx) => (
                  <div
                    key={scene.id}
                    className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono text-slate-500">Scen {idx + 1}</span>
                      <div className="flex items-center gap-2">
                        <label className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 cursor-pointer">
                          <ImagePlus className="w-3.5 h-3.5" />
                          Bild
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => handleSceneImageUpload(scene.id, e.target.files?.[0])}
                            className="hidden"
                          />
                        </label>
                        {scene.backgroundImage && (
                          <button
                            type="button"
                            onClick={() => handleUpdateScene(scene.id, { backgroundImage: undefined })}
                            className="text-xs text-slate-500 hover:text-red-600 cursor-pointer"
                          >
                            Rensa bild
                          </button>
                        )}
                        {storyboard.scenes.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveScene(scene.id)}
                            className="text-slate-400 hover:text-red-600 cursor-pointer"
                            title="Ta bort scen"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <input
                      type="text"
                      value={scene.kicker}
                      onChange={(e) => handleUpdateScene(scene.id, { kicker: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded"
                    />
                    <input
                      type="text"
                      value={scene.headline}
                      onChange={(e) => handleUpdateScene(scene.id, { headline: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded"
                    />
                    <input
                      type="text"
                      value={scene.subtitle}
                      onChange={(e) => handleUpdateScene(scene.id, { subtitle: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded"
                    />

                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={scene.motion}
                        onChange={(e) =>
                          handleUpdateScene(scene.id, { motion: e.target.value as SceneMotion })
                        }
                        className="px-2 py-1 text-xs bg-white border border-slate-200 rounded"
                      >
                        <option value="zoom-in">Zooma in</option>
                        <option value="zoom-out">Zooma ut</option>
                        <option value="pan-left">Panorera vänster</option>
                        <option value="pan-right">Panorera höger</option>
                        <option value="drift">Mjuk rörelse</option>
                      </select>
                      <select
                        value={scene.layout}
                        onChange={(e) =>
                          handleUpdateScene(scene.id, {
                            layout: e.target.value as VideoScene['layout'],
                          })
                        }
                        className="px-2 py-1 text-xs bg-white border border-slate-200 rounded"
                      >
                        <option value="centered">Centrerad</option>
                        <option value="editorial-left">Vänster</option>
                        <option value="minimal-bottom">Nere</option>
                        <option value="split-accent">Redaktionell</option>
                      </select>
                      <input
                        type="number"
                        min={2}
                        max={20}
                        step={0.5}
                        value={scene.durationSec}
                        onChange={(e) =>
                          handleUpdateScene(scene.id, {
                            durationSec: Math.min(20, Math.max(2, Number(e.target.value) || 6)),
                          })
                        }
                        className="px-2 py-1 text-xs tabular-nums bg-white border border-slate-200 rounded"
                        aria-label="Längd i sekunder"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 space-y-5 lg:sticky lg:top-24">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <input
                  type="text"
                  value={storyboard.title}
                  onChange={(e) => setStoryboard((prev) => ({ ...prev, title: e.target.value }))}
                  className="font-display text-base font-semibold text-slate-900 bg-transparent border-b border-transparent focus:border-slate-300 focus:outline-none w-full"
                />
                <span className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                  {currentTime.toFixed(1)}s / {totalDuration.toFixed(1)}s
                </span>
              </div>

              <div className="bg-slate-950 rounded-lg overflow-hidden flex items-center justify-center p-2">
                <canvas
                  ref={canvasRef}
                  width={canvasSize.w}
                  height={canvasSize.h}
                  className={`rounded max-h-[460px] w-auto h-auto ${
                    storyboard.aspectRatio === '16:9' ? 'w-full' : 'max-h-[500px]'
                  }`}
                />
              </div>

              <input
                type="range"
                min={0}
                max={totalDuration}
                step={0.05}
                value={currentTime}
                disabled={isRecording}
                onChange={(e) => {
                  setIsPlaying(false);
                  setCurrentTime(Number(e.target.value));
                }}
                className="w-full accent-[#1D4ED8]"
                aria-label="Tidslinje"
              />

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => {
                      if (currentTime >= totalDuration) setCurrentTime(0);
                      setIsPlaying((p) => !p);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer disabled:opacity-50"
                  >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    {isPlaying ? 'Pausa' : 'Spela upp'}
                  </button>
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => {
                      setIsPlaying(false);
                      setCurrentTime(0);
                    }}
                    className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
                    title="Börja om"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => setWithAudio((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                  >
                    {withAudio ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                    {withAudio ? 'Med ljud' : 'Tyst'}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleRecordAndExport}
                  disabled={isRecording}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  {isRecording ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Exporterar {recordProgress}%
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      Skapa & exportera video
                    </>
                  )}
                </button>
              </div>

              {recordedBlob && (
                <div className="mt-2 pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600">
                    Färdig videofil ·{' '}
                    <span className="tabular-nums">{formatBytes(recordedBlob.blob.size)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href={recordedBlob.url}
                      download={`${storyboard.title.toLowerCase().replace(/[^a-z0-9åäö-]+/gi, '-') || 'nordvard-video'}.${recordedBlob.mime.includes('mp4') ? 'mp4' : 'webm'}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Ladda ner
                    </a>
                    <button
                      type="button"
                      onClick={handleSaveToServer}
                      disabled={isUploading}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
                    >
                      {isUploading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <UploadCloud className="w-3.5 h-3.5" />
                      )}
                      Spara i NordVärd
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Saved Videos Library */}
      <section className="space-y-5 pt-4 border-t border-slate-200">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Mina sparade videor
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Hostas direkt på en egen adress. Välj två eller flera klipp för att sammanfoga dem
              till en långfilm på 1 min eller mer.
            </p>
          </div>
          {videos.length >= 2 && selectedMergeIds.length === 0 && (
            <span className="text-xs text-slate-500 whitespace-nowrap">
              Markera klipp nedan för att bygga 1 min+ film
            </span>
          )}
        </div>

        {selectedMergeVideos.length > 0 && (
          <div className="bg-slate-900 text-white rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-sm font-semibold">
                <Layers className="w-4 h-4 text-[#60A5FA]" />
                {selectedMergeVideos.length} klipp valda ·{' '}
                <span className="tabular-nums text-[#93C5FD]">
                  {formatDuration(totalMergeDuration)} ({Math.round(totalMergeDuration)}s)
                </span>
              </div>
              <p className="text-xs text-slate-300">
                Ordning: {selectedMergeVideos.map((v, i) => `${i + 1}. ${v.title}`).join(' → ')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={mergeTitle}
                onChange={(e) => setMergeTitle(e.target.value)}
                placeholder="Titel på långfilm (valfritt)"
                className="px-3 py-1.5 text-xs bg-slate-800 border border-slate-700 rounded-md text-white placeholder:text-slate-400 focus:outline-none focus:border-[#60A5FA] min-w-[190px]"
              />
              <button
                type="button"
                disabled={isMerging}
                onClick={() => setSelectedMergeIds([])}
                className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
              >
                Rensa
              </button>
              <button
                type="button"
                disabled={isMerging || selectedMergeVideos.length < 2}
                onClick={handleMergeVideos}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium bg-[#1D4ED8] hover:bg-[#2563EB] text-white rounded-md cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {isMerging ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Sammanfogar {mergeProgress}%
                  </>
                ) : (
                  <>
                    <Layers className="w-3.5 h-3.5" />
                    Sammanfoga videor
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {videos.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-600">
            Inga sparade videor ännu. Generera en AI-film ovan för att se den här.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {videos.map((video) => {
              const mergeOrder = selectedMergeIds.indexOf(video.id);
              const isSelected = mergeOrder !== -1;
              const canExtend = Boolean(video.interactionId && video.durationSec < 28);
              const extendAdd = Math.min(10, 30 - video.durationSec);

              return (
                <article
                  key={video.id}
                  className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-colors ${
                    isSelected ? 'border-[#1D4ED8] ring-1 ring-[#1D4ED8]' : 'border-slate-200'
                  }`}
                >
                  <video
                    src={video.url}
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full aspect-video bg-slate-950 object-contain"
                  />
                  <div className="p-4 flex-1 flex flex-col">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs text-slate-500 tabular-nums">
                        {video.aspectRatio} · {formatDuration(video.durationSec)} ·{' '}
                        {formatBytes(video.sizeBytes)}
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleMergeSelection(video.id)}
                        disabled={isMerging}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer whitespace-nowrap ${
                          isSelected
                            ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-slate-400'
                        }`}
                      >
                        {isSelected ? `Vald #${mergeOrder + 1}` : 'Välj klipp'}
                      </button>
                    </div>
                    <h3 className="mt-1.5 font-display text-base font-semibold text-slate-900 truncate">
                      {video.title}
                    </h3>
                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onEmbedInSite(video)}
                          className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                        >
                          Infoga
                        </button>
                        {canExtend && (
                          <button
                            type="button"
                            onClick={() => handleExtendOmniVideo(video)}
                            disabled={extendingVideoId === video.id || isGeneratingOmni}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-[#1D4ED8] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          >
                            {extendingVideoId === video.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <FastForward className="w-3 h-3" />
                            )}
                            +{extendAdd}s
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleCopyEmbed(video)}
                          title="Kopiera inbäddningskod"
                          className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer"
                        >
                          {copiedId === video.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onVideoDeleted(video.id)}
                          title="Ta bort video"
                          className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
