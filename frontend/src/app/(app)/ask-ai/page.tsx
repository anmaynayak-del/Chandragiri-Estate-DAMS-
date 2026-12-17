'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useToast } from '../../../context/ToastContext';
import { api } from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { ArrowUp, CalendarDays, Download, History, LoaderCircle, Mic, SlidersHorizontal, SquarePen, Square, X } from 'lucide-react';
import { useRecordedVoice } from '../../../lib/useRecordedVoice';
import AiAttendanceEditor from '../../../components/AiAttendanceEditor';
import { formatDateDDMMYYYY } from '../../../lib/dates';
import { attendanceStatusLabel } from '../../../lib/wages';
import type { AiAttendancePreview } from '../../../types';

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

interface SpeechRecognitionResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export default function AskAiPage() {
  const { showToast } = useToast();
  const { isAdmin } = useAuth();

  const [messages, setMessages] = useState<Message[]>([]);
  const threadRef = useRef('');
  const [history, setHistory] = useState<{ id: string; title: string }[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [failedRequest, setFailedRequest] = useState<{ prompt: string; requestId: string; pendingToken?: string } | null>(null);
  const refreshHistory = useCallback(async () => {
    try { setHistory((await api.getChats()).conversations); setHistoryError(''); }
    catch { setHistoryError('Chat history could not be loaded.'); }
  }, []);
  useEffect(() => { void refreshHistory(); }, [refreshHistory]);
  const getConversationId = () => threadRef.current || (threadRef.current = crypto.randomUUID());
  const [input, setInput] = useState('');
  const longDraft = input.length > 40 || input.includes('\n');
  const [loading, setLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speechLanguage, setSpeechLanguage] = useState('en-IN');
  const [speechSupported, setSpeechSupported] = useState<boolean | null>(null);
  const [speechError, setSpeechError] = useState('');
  const [recordedMode, setRecordedMode] = useState(false);
  const [voiceOptionsOpen, setVoiceOptionsOpen] = useState(false);
  const [attendanceEditorOpen, setAttendanceEditorOpen] = useState(false);
  const appendTranscript = useCallback((text: string) => setInput((previous) => [previous.trim(), text].filter(Boolean).join(' ')), []);
  const voice = useRecordedVoice(speechLanguage, appendTranscript);
  const voiceBusy = voice.status === 'starting' || voice.status === 'transcribing';
  const voiceActive = isListening || voice.status === 'recording';
  const [available, setAvailable] = useState<'ready' | 'estate-only' | 'limited' | null>(null);
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [pendingMode, setPendingMode] = useState<'confirm' | 'edit' | null>(null);

  useEffect(() => {
    void api.getAiStatus().then((status) => setAvailable(status.available ? 'ready' : status.lookupsAvailable ? 'estate-only' : 'limited'), () => setAvailable('limited'));
  }, []);

  const conversationRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sendPending = useRef(false);
  const speechPrefix = useRef('');
  const speechActive = useRef(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  const scrollToBottom = () => {
    const conversation = conversationRef.current;
    conversation?.scrollTo({ top: conversation.scrollHeight, behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    const resize = () => {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`;
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [input]);

  // Speech Recognition Setup
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const speechWindow = window as Window & { SpeechRecognition?: new () => SpeechRecognitionInstance; webkitSpeechRecognition?: new () => SpeechRecognitionInstance };
      const SpeechRecognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
      setSpeechSupported(Boolean(SpeechRecognition));
      if (SpeechRecognition) {
        const recognition = new SpeechRecognition();
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.lang = speechLanguage;

        recognition.onresult = (event: SpeechRecognitionResultEvent) => {
          if (!speechActive.current) return;
          const transcript = Array.from(event.results).map((result) => result[0]?.transcript || '').join(' ');
          setInput([speechPrefix.current, transcript].filter(Boolean).join(' '));
        };

        recognition.onerror = (event: { error?: string }) => {
          speechActive.current = false;
          const errors: Record<string, string> = {
            'not-allowed': 'Allow microphone access in your browser to use voice typing.',
            'service-not-allowed': 'Browser dictation is blocked. Record audio mode is ready; press the microphone to retry.',
            'audio-capture': 'No microphone was found. Connect a microphone and try again.',
            'network': 'Browser dictation could not connect. Record audio mode is ready; press the microphone to retry.',
            'no-speech': 'No speech was detected. Press the microphone and try again.',
          };
          if (['network', 'service-not-allowed'].includes(event.error || '')) setRecordedMode(true);
          if (event.error !== 'aborted') { const message = errors[event.error || ''] || 'Voice typing stopped. Please try again.'; setSpeechError(message); showToast(message, true); }
          setIsListening(false);
        };

        recognition.onend = () => {
          speechActive.current = false;
          setIsListening(false);
        };

        recognitionRef.current = recognition;
        return () => {
          speechActive.current = false;
          recognition.onend = null;
          recognition.onerror = null;
          recognition.onresult = null;
          try { recognition.stop(); } catch {}
          recognitionRef.current = null;
        };
      }
    }
  }, [showToast, speechLanguage]);

  const toggleSpeech = () => {
    if (!window.isSecureContext) {
      showToast('Voice typing requires HTTPS or localhost.', true);
      return;
    }
    if (recordedMode || !recognitionRef.current) {
      setSpeechError('');
      void voice.toggle();
      return;
    }
    if (isListening) {
      try { recognitionRef.current.stop(); }
      catch { speechActive.current = false; setIsListening(false); }
    } else {
      try {
        speechPrefix.current = input.trim();
        setSpeechError('');
        speechActive.current = true;
        recognitionRef.current.start();
        setIsListening(true);
        showToast('Listening... Speak now');
      } catch (error) {
        speechActive.current = false;
        showToast(error instanceof Error ? error.message : 'Could not start microphone', true);
        setIsListening(false);
      }
    }
  };

  const sendPrompt = async (prompt: string, retry?: { requestId: string; pendingToken?: string }) => {
    prompt = prompt.trim();
    if (!prompt || sendPending.current || loading || voiceActive || voiceBusy || attendanceEditorOpen || available === null) return;
    sendPending.current = true;
    speechActive.current = false;
    try { recognitionRef.current?.stop(); } catch {}
    setIsListening(false);
    setInput('');
    setMessages((previous) => [...previous, { role: 'user', content: prompt }]);
    setLoading(true);
    const body = { prompt, conversationId: getConversationId(), requestId: retry?.requestId || crypto.randomUUID(), ...((retry?.pendingToken || pendingToken) ? { pendingToken: retry?.pendingToken || pendingToken! } : {}) };
    setFailedRequest(null);
    try {
      const response = await api.chatWithAi(body);
      setPendingToken(response.pendingToken || null);
      setPendingMode(response.mode || null);
      setMessages((previous) => [...previous, { role: 'assistant', content: response.reply }]);
      void refreshHistory();
    } catch (error) {
      if (error instanceof Error && 'status' in error && (error.status === 400 || error.status === 409)) {
        setPendingToken(null);
        setPendingMode(null);
      }
      setMessages((previous) => [...previous, { role: 'assistant', content: error instanceof Error ? error.message : 'The assistant is unavailable. Please try again later.' }]);
      if (!(error instanceof Error && 'status' in error && Number(error.status) < 500)) setFailedRequest(body);
    } finally {
      sendPending.current = false;
      setLoading(false);
    }
  };

  const handleSend = (event: React.FormEvent) => {
    event.preventDefault();
    if (!pendingToken && !loading && !sendPending.current && !voiceActive && !voiceBusy && /^(?:(?:enter|record|edit|update|take|mark)\s+)?attendance[.!?]?$/i.test(input.trim())) {
      setInput(''); setAttendanceEditorOpen(true); return;
    }
    void sendPrompt(input.trim());
  };

  const openAttendanceEditor = () => {
    if (sendPending.current || loading || voiceActive || voiceBusy || pendingToken) return;
    setAttendanceEditorOpen(true);
  };
  const attendanceSaved = (preview: AiAttendancePreview, reply: string) => {
    setMessages((previous) => [...previous,
      { role: 'user', content: `Confirmed attendance at ${preview.farmName} on ${formatDateDDMMYYYY(preview.date)}:\n${preview.entries.map((entry) => `${entry.workerName}: ${attendanceStatusLabel(entry.before)} → ${attendanceStatusLabel(entry.after)}`).join('\n')}` },
      { role: 'assistant', content: reply },
    ]);
    setInput(''); setPendingToken(null); setPendingMode(null);
    showToast('Attendance updated through AI');
    void api.getChat(getConversationId()).then((chat) => setMessages(chat.messages)).catch(() => {});
    void refreshHistory();
  };

  const handleResetChat = () => {
    if (sendPending.current || voiceActive || voiceBusy || attendanceEditorOpen || historyLoading) return;
    if (pendingToken && !window.confirm('Start a new chat? The current attendance preview will be discarded.')) return;
    threadRef.current = ''; setFailedRequest(null);
    setMessages([]);
    setInput('');
    setSpeechError('');
    setVoiceOptionsOpen(false);
    setPendingToken(null);
    setPendingMode(null);
    showToast('Conversation reset');
    inputRef.current?.focus();
  };

  const loadChat = async (id: string) => {
    if (sendPending.current || voiceActive || voiceBusy || attendanceEditorOpen || historyLoading) return;
    if (pendingToken && !window.confirm('Open this chat? The current attendance preview will be discarded.')) return;
    setHistoryLoading(true); setHistoryError('');
    try {
      const chat = await api.getChat(id); threadRef.current = id; setMessages(chat.messages); setInput(''); setFailedRequest(null); setPendingToken(null); setPendingMode(null); setHistoryOpen(false);
    } catch (error) { setHistoryError(error instanceof Error ? error.message : 'Chat could not be loaded'); }
    finally { setHistoryLoading(false); }
  };
  const exportChats = async () => {
    if (!isAdmin || exporting) return; setExporting(true);
    try { const { downloadEstateReport } = await import('../../../lib/estateExport'); await downloadEstateReport({ chatsOnly: true }); }
    catch (error) { showToast(error instanceof Error ? error.message : 'Chat export failed', true); }
    finally { setExporting(false); }
  };

  return (
    <section aria-label="Chandragiri AI chat" className="ai-workspace relative flex min-h-0 w-full flex-1 flex-col text-[var(--text-body)]">
      <nav aria-label="AI chat navigation" className="absolute inset-y-0 left-0 z-20 flex w-14 flex-col items-center gap-3 border-r border-[var(--border)] bg-[var(--surface)] py-4 sm:w-16">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <button type="button" aria-label="Open navigation menu" title="Open navigation menu" onClick={() => window.dispatchEvent(new Event('chandragiri:open-navigation'))} className="mb-3 rounded-xl p-1.5 hover:bg-[var(--surface-hover)]"><img src="/logo-clean.png" alt="Chandragiri Estate" width="34" height="34" className="rounded-full bg-[var(--surface)]" /></button>
        <button type="button" aria-label="Start new conversation" title="New chat" disabled={loading || voiceActive || voiceBusy || historyLoading || attendanceEditorOpen} onClick={handleResetChat} className="rounded-xl p-2.5 hover:bg-[var(--surface-hover)] disabled:opacity-40"><SquarePen className="h-5 w-5" /></button>
        <button type="button" aria-label="Chat history" title="Chat history" aria-expanded={historyOpen} onClick={() => { setHistoryOpen(!historyOpen); void refreshHistory(); }} className="rounded-xl p-2.5 hover:bg-[var(--surface-hover)]"><History className="h-5 w-5" /></button>
        {isAdmin && <button type="button" aria-label="Download my chat history" title="Download my chat history" disabled={exporting} onClick={() => void exportChats()} className="rounded-xl p-2.5 hover:bg-[var(--surface-hover)] disabled:opacity-40"><Download className="h-5 w-5" /></button>}
      </nav>
      {historyOpen && <aside aria-label="Recent conversations" className="absolute inset-y-0 left-14 z-30 flex w-[min(280px,calc(100vw-56px))] flex-col border-r border-[var(--border)] bg-[var(--surface)] p-4 sm:left-16">
        <div className="mb-5 flex items-center justify-between"><h2 className="text-sm font-semibold">Recent chats</h2><button type="button" aria-label="Close chat history" onClick={() => setHistoryOpen(false)} className="p-2"><X className="h-4 w-4" /></button></div>
        <p className="mb-4 text-xs text-[var(--text-muted)]">Your latest 10 conversations. Each chat supports up to 100 messages.</p>
        {historyError && <p role="alert" className="mb-3 text-sm text-[var(--text-warning)]">{historyError} <button type="button" onClick={() => void refreshHistory()} className="underline">Retry</button></p>}
        {historyLoading && <p role="status" className="text-sm">Loading conversation...</p>}
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">{history.map((chat) => <button key={chat.id} type="button" disabled={loading || historyLoading || voiceActive || voiceBusy || attendanceEditorOpen} onClick={() => void loadChat(chat.id)} className={`block w-full truncate rounded-xl px-3 py-3 text-left text-sm hover:bg-[var(--surface-hover)] disabled:opacity-40 ${threadRef.current === chat.id ? 'bg-[var(--surface-hover)]' : ''}`}>{chat.title}</button>)}{!history.length && !historyError && <p className="text-sm text-[var(--text-muted)]">Your conversations will appear here.</p>}</div>
        {isAdmin && <button type="button" disabled={exporting} onClick={() => void exportChats()} className="mt-4 rounded-xl border border-[var(--border)] px-3 py-3 text-sm disabled:opacity-40">{exporting ? 'Preparing export...' : 'Export all my chats'}</button>}
      </aside>}
      <div className="flex min-h-0 flex-1 flex-col pl-[4.25rem] pr-4 pt-5 pb-4 sm:pl-24 sm:pr-8 sm:pt-6">
      <header className="mx-auto flex w-full shrink-0 flex-wrap items-center justify-between gap-2 pr-12 pb-4 sm:pr-14 sm:pb-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="text-sm font-semibold text-[var(--text-strong)] sm:text-base">Chandragiri AI</span>
          <span className="hidden items-center gap-1.5 text-[11px] text-[var(--text-muted)] sm:flex">
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${available && available !== 'limited' ? 'bg-[var(--primary)]' : 'bg-[var(--text-warning)]'}`} />
            {available === null ? 'Connecting' : available === 'ready' ? 'Ready' : available === 'estate-only' ? 'Estate lookups ready' : 'Limited availability'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1"><button type="button" onClick={openAttendanceEditor} disabled={loading || voiceActive || voiceBusy || Boolean(pendingToken)} aria-label="Open attendance editor" title={pendingToken ? 'Finish or cancel the current preview first' : 'Record or edit attendance'} className="flex min-h-10 items-center gap-1.5 rounded-full px-2 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--surface-hover)] disabled:opacity-40"><CalendarDays aria-hidden="true" className="h-4 w-4" /><span>Attendance</span></button>
</div>
      </header>

      <div className={`mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col ${messages.length === 0 ? 'justify-center pb-[12vh]' : ''}`}>
      <div ref={conversationRef} className={`min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:thin] ${messages.length ? 'flex-1' : ''}`}>
        {messages.length === 0 ? (
          <div className="mx-auto flex max-w-3xl flex-col items-center justify-center px-1 pb-8 text-center">
            <h1 className="text-2xl font-normal tracking-tight text-[var(--text-strong)] sm:text-3xl">What’s on the agenda today?</h1>
          </div>
        ) : (
          <div role="log" aria-label="Conversation" aria-live="polite" aria-relevant="additions" className="mx-auto flex w-full max-w-3xl flex-col gap-7 px-1 pt-3 pb-6 sm:gap-8">
            {messages.map((message, index) => (
              <article key={index} aria-label={message.role === 'user' ? 'You' : 'Chandragiri AI'} className={message.role === 'user' ? 'flex justify-end' : 'w-full'}>
                <div className={message.role === 'user'
                  ? 'max-w-[90%] rounded-3xl bg-[var(--surface-hover)] px-4 py-3 text-sm leading-7 whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--text-strong)] sm:max-w-[80%] sm:px-5 sm:text-base'
                  : 'px-1 text-sm leading-7 whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--text-body)] sm:text-base'}>{message.content}</div>
              </article>
            ))}
            {loading && <div role="status" className="flex items-center gap-2 px-1 text-sm text-[var(--text-muted)]"><LoaderCircle aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />Thinking...</div>}
          </div>
        )}
      </div>

      <div className="mx-auto w-full max-w-3xl shrink-0 pt-3">
        {pendingToken && (
          <div className="mb-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4">
            <p className="mb-2.5 text-xs font-medium text-[var(--text-muted)]">{pendingMode === 'confirm' ? 'Review the proposed attendance changes above.' : 'Tell me what to change in the message box.'}</p>
            <div className="flex flex-wrap items-center gap-2">
              {pendingMode === 'confirm' && <>
                <button type="button" disabled={loading || voiceActive || voiceBusy} onClick={() => void sendPrompt('yes')} className="rounded-full bg-[var(--primary)] px-4 py-2 text-sm font-semibold text-[var(--primary-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:opacity-40">Yes, save</button>
                <button type="button" disabled={loading || voiceActive || voiceBusy} onClick={() => void sendPrompt('no')} className="rounded-full border border-[var(--border)] px-4 py-2 text-sm font-medium hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:opacity-40">No, edit</button>
              </>}
              <button type="button" disabled={loading || voiceActive || voiceBusy} onClick={() => void sendPrompt('cancel')} className="rounded-full px-4 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:opacity-40">Cancel</button>
            </div>
          </div>
        )}
        {voiceOptionsOpen && (
          <div id="ai-voice-options" className="mb-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-xs text-[var(--text-muted)]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
              <label htmlFor="speech-language" className="flex items-center gap-2">Voice language
                <select id="speech-language" value={speechLanguage} disabled={voiceActive || voiceBusy || loading} onChange={(event) => setSpeechLanguage(event.target.value)} className="max-w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-2 text-[var(--text-body)]">
                  <option value="en-IN">English (India)</option><option value="kn-IN">Kannada</option><option value="hi-IN">Hindi</option><option value="ta-IN">Tamil</option><option value="te-IN">Telugu</option><option value="ml-IN">Malayalam</option>
                </select>
              </label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={recordedMode || speechSupported === false} disabled={voiceActive || voiceBusy || loading || speechSupported === false} onChange={(event) => setRecordedMode(event.target.checked)} />Record audio</label>
            </div>
            {speechSupported === false && <p className="mt-3 leading-relaxed">Browser dictation is unavailable here. The microphone uses recorded audio instead.</p>}
          </div>
        )}
        {failedRequest && <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 text-sm text-[var(--text-warning)]"><span>Check the saved conversation or retry this request.</span><button type="button" disabled={loading} onClick={() => void sendPrompt(failedRequest.prompt, failedRequest)} className="underline">Retry request</button><button type="button" disabled={loading} onClick={() => void loadChat(getConversationId())} className="underline">Reload conversation</button></div>}
        <form onSubmit={handleSend} className={`flex items-end gap-1 rounded-[2rem] border border-[var(--border)] bg-[var(--surface)] p-2 shadow-xs transition-colors focus-within:border-[var(--primary)] sm:p-2.5 ${longDraft ? 'flex-wrap sm:flex-nowrap' : ''}`}>
          <textarea ref={inputRef} rows={1} maxLength={4000} value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} disabled={available === null || voiceActive || voiceBusy || historyLoading} placeholder="Ask anything" aria-label="Message Chandragiri AI" className={`block max-h-[180px] min-h-10 min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-1.5 text-base leading-7 text-[var(--text-strong)] outline-none [scrollbar-width:none] placeholder:text-[var(--text-muted)] focus-visible:shadow-none! ${longDraft ? 'order-1 basis-full sm:order-2 sm:basis-auto' : 'order-2'}`} />
          <div className="contents">
            <button type="button" onClick={() => setVoiceOptionsOpen((open) => !open)} aria-label="Voice options" title="Voice options" aria-expanded={voiceOptionsOpen} aria-controls="ai-voice-options" className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--primary)] ${longDraft ? 'order-2 sm:order-1' : ''} ${voiceOptionsOpen ? 'bg-[var(--surface-hover)] text-[var(--text-strong)]' : 'text-[var(--text-muted)]'}`}><SlidersHorizontal aria-hidden="true" className="h-4 w-4" /></button>
            <div className="order-3 ml-auto flex items-center gap-1 sm:ml-0">
              <button type="button" onClick={toggleSpeech} disabled={loading || voiceBusy} title={voiceActive ? 'Stop voice typing' : 'Voice typing'} aria-label={voiceActive ? 'Stop voice typing' : 'Voice typing'} aria-pressed={voiceActive} className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:opacity-40 ${voiceActive ? 'bg-[var(--danger-light)] text-[var(--danger)]' : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)]'}`}>{voiceBusy ? <LoaderCircle aria-hidden="true" className="h-5 w-5 motion-safe:animate-spin" /> : voiceActive ? <Square aria-hidden="true" className="h-4 w-4 fill-current" /> : <Mic aria-hidden="true" className="h-5 w-5" />}</button>
              <button type="submit" disabled={!input.trim() || loading || available === null || voiceActive || voiceBusy} title="Send message" aria-label="Send message" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-foreground)] transition-opacity hover:bg-[var(--primary-hover)] focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:cursor-default disabled:opacity-30">{loading ? <LoaderCircle aria-hidden="true" className="h-5 w-5 motion-safe:animate-spin" /> : <ArrowUp aria-hidden="true" className="h-5 w-5" />}</button>
            </div>
          </div>
        </form>
        {voiceActive && <p role="status" className="mt-2 text-center text-xs text-[var(--text-muted)]">Listening. Press the microphone again to stop.</p>}
        {voiceBusy && <p role="status" className="mt-2 text-center text-xs text-[var(--text-muted)]">{voice.status === 'starting' ? 'Starting microphone...' : 'Converting speech to text...'}</p>}
        {(recordedMode || speechSupported === false) && <p className="mt-2 text-center text-xs leading-relaxed text-[var(--text-muted)]">Record up to 30 seconds. Audio is sent to Google Gemini for transcription. Review the text before sending.</p>}
        {voice.error && <p role="alert" className="mt-2 text-center text-xs text-[var(--danger)]">{voice.error}</p>}
        {speechError && <p role="alert" className="mt-2 text-center text-xs text-[var(--danger)]">{speechError}</p>}
        <p className="mt-2.5 px-2 text-center text-[11px] leading-relaxed text-[var(--text-muted)]">Attendance changes are saved only after you confirm.</p>
      </div>
      </div>
      </div>
      <AiAttendanceEditor isOpen={attendanceEditorOpen} getConversationId={getConversationId} onClose={() => { setAttendanceEditorOpen(false); void refreshHistory(); if (threadRef.current) void api.getChat(threadRef.current).then((chat) => setMessages(chat.messages)).catch(() => {}); }} onSaved={attendanceSaved} />
    </section>
  );
}
