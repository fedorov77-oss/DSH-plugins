window.__ModuleLoader__.load({
  id: 'miishka-dsh-voice',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;
    const BRIDGE = 'http://127.0.0.1:8765';

    // Capture tuning: a noisy mic needs the higher speech gate, otherwise the
    // recorder never sees silence and runs into the 18 s cap.
    const START_RMS = 0.018;
    const SILENCE_RMS = 0.012;
    const SILENT_MS = 300;
    const MAX_MS = 18000;

    function downsample(input, from, to) {
      if (from === to) return input;
      const ratio = from / to;
      const length = Math.round(input.length / ratio);
      const out = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(input.length, Math.floor((i + 1) * ratio));
        let sum = 0;
        for (let j = start; j < end; j++) sum += input[j];
        out[i] = sum / Math.max(1, end - start);
      }
      return out;
    }

    function encodeWav(samples, sampleRate) {
      const buffer = new ArrayBuffer(44 + samples.length * 2);
      const view = new DataView(buffer);
      const write = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
      };
      write(0, 'RIFF');
      view.setUint32(4, 36 + samples.length * 2, true);
      write(8, 'WAVE');
      write(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      write(36, 'data');
      view.setUint32(40, samples.length * 2, true);
      let offset = 44;
      for (let i = 0; i < samples.length; i++, offset += 2) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }
      return new Blob([view], { type: 'audio/wav' });
    }

    function VoiceButton(props) {
      const inputActions = props.inputActions;
      const [on, setOn] = useState(false);
      const [note, setNote] = useState('');
      const ctxRef = useRef(null);
      const streamRef = useRef(null);
      const processorRef = useRef(null);
      const sourceRef = useRef(null);
      const onRef = useRef(false);
      const sendingRef = useRef(false);
      const activeRef = useRef(false);
      const wakeRef = useRef(false);
      const preRef = useRef([]);
      const speechRef = useRef([]);
      const lastVoiceRef = useRef(0);
      const silenceRef = useRef(0);
      const startedRef = useRef(0);

      const setMode = useCallback((next) => {
        fetch(BRIDGE + '/mode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ on: next }),
        }).catch(() => {});
      }, []);

      const sendPrompt = useCallback((text) => {
        if (!inputActions) return;
        const clean = String(text || '').trim();
        if (!clean) return;
        inputActions.setDraft(clean);
        inputActions.submit();
      }, [inputActions]);

      const handleTranscript = useCallback((text) => {
        const normalized = text
          .toLowerCase()
          .replace(/[.,!?;:]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const isStop = /советник[,\s]*(стоп|отбой|хватит)/.test(normalized);
        if (isStop) {
          wakeRef.current = false;
          setNote('Скажи «Советник»');
          return;
        }
        // The button press itself means "I am talking": no wake word needed.
        // Continuous listening (wake word) still works after a stop.
        const rest = text.replace(/советник[,\s]*/gi, ' ').trim();
        if (!wakeRef.current) {
          wakeRef.current = true;
          setNote('Слушаю');
          if (rest) sendPrompt(rest);
          return;
        }
        setNote('→ ' + text);
        sendPrompt(text);
      }, [sendPrompt]);

      const stopAll = useCallback(() => {
        onRef.current = false;
        wakeRef.current = false;
        activeRef.current = false;
        setOn(false);
        setMode(false);
        preRef.current = [];
        speechRef.current = [];
        if (processorRef.current) {
          try { processorRef.current.disconnect(); } catch (_) {}
          processorRef.current.onaudioprocess = null;
          processorRef.current = null;
        }
        if (sourceRef.current) {
          try { sourceRef.current.disconnect(); } catch (_) {}
          sourceRef.current = null;
        }
        if (ctxRef.current) {
          try { ctxRef.current.close(); } catch (_) {}
          ctxRef.current = null;
        }
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        }
      }, [setMode]);

      const sendAudio = useCallback(async (samples, sampleRate) => {
        if (!inputActions || sendingRef.current) return;
        sendingRef.current = true;
        try {
          const blob = encodeWav(samples, sampleRate);
          const response = await fetch(BRIDGE + '/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'audio/wav' },
            body: blob,
          });
          const data = await response.json();
          const text = String(data.text || '').trim();
          if (!data.ok || !text) {
            setNote('Не расслышал');
            return;
          }
          handleTranscript(text);
        } catch (err) {
          setNote('ASR недоступен');
        } finally {
          sendingRef.current = false;
        }
      }, [handleTranscript, inputActions]);

      const start = useCallback(async () => {
        if (onRef.current) return;
        setNote('Включаю микрофон…');
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          const ctx = new AudioCtx({ latencyHint: 'interactive' });
          await ctx.resume();
          const source = ctx.createMediaStreamSource(stream);
          const processor = ctx.createScriptProcessor(4096, 1, 1);
          streamRef.current = stream;
          ctxRef.current = ctx;
          sourceRef.current = source;
          processorRef.current = processor;
          onRef.current = true;
          wakeRef.current = true;
          setOn(true);
          setMode(true);
          setNote('Говори');
          processor.onaudioprocess = (event) => {
            if (!onRef.current || sendingRef.current) return;
            const input = event.inputBuffer.getChannelData(0);
            const rms = Math.sqrt(input.reduce((s, v) => s + v * v, 0) / input.length);
            const now = Date.now();
            if (!activeRef.current) {
              preRef.current.push(new Float32Array(input));
              if (preRef.current.length > 8) preRef.current.shift();
              if (rms > START_RMS) {
                activeRef.current = true;
                startedRef.current = now;
                lastVoiceRef.current = now;
                silenceRef.current = 0;
                speechRef.current = preRef.current.slice();
                preRef.current = [];
              }
              return;
            }
            speechRef.current.push(new Float32Array(input));
            if (rms > SILENCE_RMS) {
              lastVoiceRef.current = now;
              silenceRef.current = 0;
            } else if (!silenceRef.current) {
              silenceRef.current = now;
            }
            const silentFor = silenceRef.current ? now - silenceRef.current : 0;
            const totalFor = now - startedRef.current;
            if (silentFor > SILENT_MS || totalFor > MAX_MS) {
              activeRef.current = false;
              silenceRef.current = 0;
              const chunks = speechRef.current;
              speechRef.current = [];
              const total = chunks.reduce((n, c) => n + c.length, 0);
              const merged = new Float32Array(total);
              let pos = 0;
              for (const c of chunks) { merged.set(c, pos); pos += c.length; }
              const down = downsample(merged, ctx.sampleRate, 16000);
              if (down.length > 8000) sendAudio(down, 16000);
            }
          };
          source.connect(processor);
          processor.connect(ctx.destination);
        } catch (err) {
          setNote('Нет доступа к микрофону');
          stopAll();
        }
      }, [sendAudio, stopAll]);

      useEffect(() => () => stopAll(), [stopAll]);

      const toggle = useCallback(() => {
        if (onRef.current) {
          stopAll();
          setNote('');
        } else {
          start();
        }
      }, [start, stopAll]);

      return h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
        h('button', {
          type: 'button',
          onClick: toggle,
          'aria-pressed': on,
          title: 'Голосовой режим «Советник»',
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 5, height: 28,
            padding: '0 9px', borderRadius: 999, cursor: 'pointer',
            border: '1px solid var(--dsw-alias-border-secondary, #cbd5e1)',
            background: on ? 'var(--dsw-alias-bg-accent, #192649)' : 'transparent',
            color: on ? 'var(--dsw-alias-text-on-accent, #fff)' : 'var(--dsw-alias-text-primary, #0a111a)',
            fontSize: 11, fontFamily: 'inherit', whiteSpace: 'nowrap',
          },
        }, on ? '● Советник' : '🎙 Советник'),
        note ? h('span', {
          style: {
            fontSize: 10, color: 'var(--dsw-alias-text-secondary, #657b8d)',
            maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          },
        }, note) : null,
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'dsh-voice',
          order: 20,
        }, VoiceButton));
      },
    };
  },
});
