'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from './api';

export function useRecordedVoice(language: string, onTranscript: (text: string) => void) {
  const [status, setStatus] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
  const [error, setError] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (recorder.current) { recorder.current.onstop = null; if (recorder.current.state !== 'inactive') recorder.current.stop(); }
    stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; recorder.current = null;
  }, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; cancel(); }; }, [cancel]);

  const toggle = async () => {
    if (recorder.current?.state === 'recording') { recorder.current.stop(); return; }
    if (status !== 'idle') return;
    setError(''); setStatus('starting');
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('Audio recording is unavailable. Open this page in Chrome, Edge or Safari.');
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('This browser cannot record a supported audio format.');
      const capture = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { capture.getTracks().forEach((track) => track.stop()); return; }
      stream.current = capture;
      const media = new MediaRecorder(capture, { mimeType, audioBitsPerSecond: 24000 });
      recorder.current = media;
      const chunks: Blob[] = [];
      media.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      media.onerror = () => { cancel(); if (mounted.current) { setStatus('idle'); setError('Audio recording failed. Please try again.'); } };
      media.onstop = async () => {
        if (timer.current) clearTimeout(timer.current);
        capture.getTracks().forEach((track) => track.stop()); stream.current = null; recorder.current = null;
        if (!mounted.current) return;
        setStatus('transcribing');
        try {
          const blob = new Blob(chunks, { type: mimeType });
          if (blob.size < 100) throw new Error('No audio was recorded. Please try again.');
          if (blob.size > 180000) throw new Error('Recording is too large. Try a shorter clip.');
          const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('Audio could not be read')); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(blob); });
          const response = await request<{ text: string }>('/ai/transcribe', { method: 'POST', body: JSON.stringify({ audio: data, mimeType: mimeType.split(';')[0], language }) });
          if (mounted.current) onTranscript(response.text);
        } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : 'Voice transcription failed. Please try again.'); }
        finally { if (mounted.current) setStatus('idle'); }
      };
      media.start(); setStatus('recording');
      timer.current = setTimeout(() => { if (media.state === 'recording') media.stop(); }, 30000);
    } catch (cause) {
      cancel();
      if (mounted.current) { setStatus('idle'); setError(cause instanceof DOMException && cause.name === 'NotAllowedError' ? 'Allow microphone access in your browser settings to record speech.' : cause instanceof Error ? cause.message : 'Microphone could not be started.'); }
    }
  };
  return { status, error, toggle };
}
