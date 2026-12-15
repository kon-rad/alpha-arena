<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { t, formatNumber } from '../../../i18n/index.js';
import { animatePortrait, cameraFrame } from '../../../arena/avatarVideo.js';
import { connectHostedAvatar } from '../../../arena/hostedAvatar.js';
import {
  authorizeCall,
  validateCallOffer,
} from '../../../arena/callCheckout.js';
import { createCallSpeaker } from '../../../arena/callAudio.js';

const props = defineProps({
  persona: { type: Object, required: true },
  getContext: { type: Function, default: () => ({}) },
});
const emit = defineEmits(['ended', 'sign-in']);
const stage = ref('ready'),
  session = ref(null),
  providers = ref(null),
  needsLogin = ref(false);
const error = ref(''),
  note = ref(''),
  draft = ref(''),
  messages = ref([]),
  busy = ref(false);
const cameraOnStart = ref(true),
  shareVision = ref(false),
  voiceEnabled = ref(true),
  mic = ref(false),
  micPending = ref(false);
const selfVideo = ref(null),
  cameraStream = shallowRef(null),
  avatarCanvas = ref(null),
  avatarVideo = ref(null),
  avatarReady = ref(false),
  bridgeVideo = ref(null),
  bridgeReady = ref(false),
  transcript = ref(null);
const elapsed = ref(0);
let clipAbort;
let live = true,
  startKey,
  pendingTurn,
  sendAbort,
  speechAbort,
  mediaVersion = 0,
  micVersion = 0;
let recorder,
  recognition,
  micStream,
  stopClipTimer,
  timer,
  stopAvatar,
  hosted,
  speaker,
  startAt,
  finishPromise;
const lifetime = new AbortController();
const callPath = () => '/api/v1/me/calls/' + session.value.id;
const clock = computed(
  () =>
    Math.floor(elapsed.value / 60)
      .toString()
      .padStart(2, '0') +
    ':' +
    (elapsed.value % 60).toString().padStart(2, '0'),
);
const dictation = () =>
  window.SpeechRecognition || window.webkitSpeechRecognition;
const canSpeak = computed(() =>
  Boolean(
    providers.value?.stt
      ? window.MediaRecorder && navigator.mediaDevices?.getUserMedia
      : dictation(),
  ),
);
const lastAnswer = computed(() =>
  messages.value.at(-1)?.role === 'assistant'
    ? messages.value.at(-1).content
    : '',
);
const billing = ref(null),
  quote = ref(null),
  pairing = ref(''),
  paying = ref(false),
  remaining = ref(0);
let authAddress = '',
  renewalKey,
  paymentController;
const active = () =>
  live &&
  stage.value === 'live' &&
  (billing.value?.mode !== 'x402' ||
    Date.parse(billing.value.paidUntil) > Date.now());
const storageKey = () =>
  'arena-call-payment:' + authAddress + ':' + props.persona.id;
function readPending() {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey()));
  } catch {
    return null;
  }
}
function persistPending(payment) {
  sessionStorage.setItem(storageKey(), JSON.stringify(payment));
}
function clearPending() {
  try {
    sessionStorage.removeItem(storageKey());
  } catch {}
}
function updateBilling(next) {
  billing.value = next;
  remaining.value = next?.paidUntil
    ? Math.max(0, Math.ceil((Date.parse(next.paidUntil) - Date.now()) / 1000))
    : 0;
}
function stopPayment() {
  paymentController?.abort();
  paymentController = null;
  pairing.value = '';
  quote.value = null;
}
function displayPrice(micros) {
  return formatNumber(micros / 1e6, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });
}
async function getInterval(url, body, operation) {
  const stored = readPending();
  const recovery =
    stored?.url === url && stored?.requestId === body.requestId ? stored : null;
  try {
    const result = await api(url, {
      method: 'POST',
      body: {
        ...body,
        ...(recovery && { transactionId: recovery.transactionId }),
      },
      headers: recovery?.proof ? { 'PAYMENT-SIGNATURE': recovery.proof } : {},
    });
    if (recovery) clearPending();
    return result;
  } catch (e) {
    if (e.status === 410) {
      clearPending();
      if (operation === 'start') startKey = null;
      else renewalKey = null;
    }
    if (e.status !== 402 || !e.data?.accepts) throw e;
    validateCallOffer(e.data, location.origin);
    if (recovery && recovery.memo === e.data.memo)
      throw Error(t('Payment pending'));
    if (recovery) clearPending();
    if (live && (stage.value === 'starting' || stage.value === 'live'))
      quote.value = { offer: e.data, url, body, operation };
    return null;
  }
}
async function authorizeInterval() {
  const q = quote.value;
  if (!q || paying.value) return;
  paying.value = true;
  error.value = '';
  const ctrl = new AbortController();
  paymentController = ctrl;
  try {
    const signed = await authorizeCall(q.offer, {
      projectId: providers.value?.billing?.walletConnectProjectId,
      signal: ctrl.signal,
      onPair: (uri) => {
        if (!ctrl.signal.aborted) pairing.value = uri;
      },
    });
    if (!live || quote.value !== q || ctrl.signal.aborted) return;
    const pendingPayment = {
      ...signed,
      requestId: q.body.requestId,
      url: q.url,
      memo: q.offer.memo,
    };
    persistPending(pendingPayment);
    quote.value = null;
    if (q.operation === 'start') await start();
    else await renew();
  } catch (e) {
    if (live && !ctrl.signal.aborted) error.value = e.message;
  } finally {
    paying.value = false;
    pairing.value = '';
  }
}
async function renew() {
  if (stage.value !== 'live' || billing.value?.mode !== 'x402') return;
  try {
    renewalKey ??= crypto.randomUUID();
    const result = await getInterval(
      callPath() + '/heartbeat',
      { requestId: renewalKey },
      'extend',
    );
    if (result && stage.value === 'live') {
      updateBilling(result.billing);
      renewalKey = null;
      if (
        active() &&
        providers.value?.avatar &&
        (!hosted || !(await hosted.renew()))
      ) {
        hosted?.close();
        openHosted();
      }
    }
  } catch (e) {
    if (live) error.value = e.message;
  }
}

async function api(
  url,
  {
    method = 'GET',
    body,
    signal = lifetime.signal,
    binary = false,
    keepalive = false,
    headers = {},
  } = {},
) {
  const clip = body instanceof Blob;
  const res = await fetch(url, {
    method,
    signal,
    keepalive,
    credentials: 'same-origin',
    headers: {
      ...(body && { 'Content-Type': clip ? body.type : 'application/json' }),
      ...headers,
    },
    body: body && (clip ? body : JSON.stringify(body)),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(Error(data.error || t('Call unavailable.')), {
      status: res.status,
      data,
    });
  }
  return binary ? res.blob() : res.json();
}
// Session writes finish independently of view teardown, so an acknowledged
// create can still be closed when permission or navigation changes mid-request.
async function commitSession(url, body, keepalive = false) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    return await api(url, {
      method: 'POST',
      body,
      keepalive,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}
async function configure() {
  error.value = '';
  try {
    const [caps, identity] = await Promise.all([
      api('/api/v1/calls/capabilities'),
      api('/api/v1/auth/session'),
    ]);
    if (!live) return;
    providers.value = caps;
    authAddress = identity.address || '';
    needsLogin.value = !identity.authenticated;
  } catch (e) {
    if (live) error.value = e.message;
  }
}

function stopCamera() {
  ++mediaVersion;
  shareVision.value = false;
  cameraStream.value?.getTracks().forEach((track) => {
    track.onended = null;
    track.stop();
  });
  cameraStream.value = null;
  if (selfVideo.value) selfVideo.value.srcObject = null;
}
async function startCamera() {
  const version = ++mediaVersion;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    });
    if (!active() || version !== mediaVersion) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    cameraStream.value = stream;
    selfVideo.value.srcObject = stream;
    stream.getVideoTracks()[0].onended = stopCamera;
    await selfVideo.value.play();
  } catch {
    if (active() && version === mediaVersion) {
      stopCamera();
      note.value = t('Camera unavailable. Text and voice remain available.');
    }
  }
}
async function start() {
  if (stage.value !== 'ready') return;
  if (needsLogin.value) {
    emit('sign-in');
    return;
  }
  speaker.unlock();
  stage.value = 'starting';
  error.value = '';
  try {
    const stored = readPending();
    startKey ??=
      (stored?.url === '/api/v1/me/calls' && stored.requestId) ||
      crypto.randomUUID();
    const body = { personaId: props.persona.id, requestId: startKey };
    const created =
      providers.value?.billing?.mode === 'x402'
        ? await getInterval('/api/v1/me/calls', body, 'start')
        : await commitSession('/api/v1/me/calls', body);
    if (!created) {
      if (stage.value === 'starting') stage.value = 'ready';
      return;
    }
    if (created.status === 'completed' || created.status === 'ended') {
      startKey = null;
      throw Error(t('Call has ended'));
    }
    if (!live || stage.value !== 'starting') {
      void closeSaved(created.id).catch(() => {});
      return;
    }
    session.value = created;
    providers.value = created.providers || providers.value;
    updateBilling(created.billing);
    stage.value = 'live';
    startAt = Date.now();
    elapsed.value = 0;
    timer = setInterval(() => {
      elapsed.value = Math.floor((Date.now() - startAt) / 1000);
      const previous = remaining.value;
      updateBilling(billing.value);
      if (previous > 0 && remaining.value === 0) {
        hosted?.close();
        hosted = null;
        stopSpeech();
        abortMic();
        stopCamera();
      }
    }, 500);
    await nextTick();
    openHosted();
    if (active() && cameraOnStart.value) void startCamera();
  } catch (e) {
    if (live && stage.value === 'starting') {
      stage.value = 'ready';
      error.value = e.message;
      if (e.status === 401) needsLogin.value = true;
    }
  }
}
function openHosted() {
  if (active() && providers.value?.avatar && bridgeVideo.value) {
    const base = callPath();
    hosted = connectHostedAvatar({
      video: bridgeVideo.value,
      request: (path, body, signal) =>
        api(base + '/' + path, { method: 'POST', body, signal }),
      onClosed: () => {
        bridgeReady.value = false;
      },
    });
  }
}
function stopSpeech() {
  hosted?.stop();
  speechAbort?.abort();
  speechAbort = null;
  speaker?.stop();
}
async function speak(text) {
  stopSpeech();
  if (!active() || !voiceEnabled.value || !text) return;
  if (!providers.value?.tts) {
    if (!speaker.speakText(text))
      note.value = t('Spoken playback is unavailable.');
    return;
  }
  const controller = new AbortController();
  speechAbort = controller;
  try {
    if (hosted?.ready() && (await hosted.speak(text, controller.signal)))
      return;
    if (!active() || controller.signal.aborted) return;
    const blob = await api(callPath() + '/speech', {
      method: 'POST',
      body: { text },
      binary: true,
      signal: controller.signal,
    });
    if (active() && !controller.signal.aborted) await speaker.speakAudio(blob);
  } catch (e) {
    if (active() && !controller.signal.aborted) note.value = e.message;
  }
}
watch(voiceEnabled, (on) => {
  if (!on) stopSpeech();
});
watch(shareVision, (on) => {
  if (!on && pendingTurn?.frame) pendingTurn = null;
});
async function sendTurn() {
  const text = draft.value.trim();
  if (!active() || !text || busy.value || mic.value) return;
  stopSpeech();
  busy.value = true;
  error.value = '';
  note.value = '';
  const controller = new AbortController();
  sendAbort = controller;
  try {
    if (!pendingTurn || pendingTurn.text !== text) {
      pendingTurn = {
        requestId: crypto.randomUUID(),
        text,
        context: props.getContext?.() || {},
      };
      if (shareVision.value && cameraStream.value) {
        const frame = cameraFrame(selfVideo.value);
        if (frame) pendingTurn.frame = frame;
      }
    }
    const { reply } = await api(callPath() + '/turn', {
      method: 'POST',
      body: pendingTurn,
      signal: controller.signal,
    });
    if (!active() || controller.signal.aborted) return;
    messages.value.push(
      { role: 'user', content: text },
      { role: 'assistant', content: reply },
    );
    draft.value = '';
    pendingTurn = null;
    await nextTick();
    if (transcript.value)
      transcript.value.scrollTop = transcript.value.scrollHeight;
    if (active()) void speak(reply);
  } catch (e) {
    if (active() && !controller.signal.aborted) {
      error.value = e.message;
      if (e.status === 401) {
        needsLogin.value = true;
        localEnd();
        stage.value = 'ended';
      }
    }
  } finally {
    if (sendAbort === controller) {
      sendAbort = null;
      busy.value = false;
    }
  }
}

function clearMic() {
  clearTimeout(stopClipTimer);
  micStream?.getTracks().forEach((track) => track.stop());
  micStream = null;
  mic.value = false;
}
function abortMic() {
  ++micVersion;
  clipAbort?.abort();
  clipAbort = null;
  if (recognition) {
    recognition.onend = recognition.onresult = recognition.onerror = null;
    recognition.abort();
    recognition = null;
  }
  if (recorder) {
    recorder.onstop = recorder.ondataavailable = recorder.onerror = null;
    if (recorder.state !== 'inactive') recorder.stop();
    recorder = null;
  }
  clearMic();
  micPending.value = false;
}
async function record() {
  if (mic.value) {
    if (recognition) recognition.stop();
    if (recorder?.state === 'recording') recorder.stop();
    return;
  }
  if (!active() || micPending.value || busy.value) return;
  stopSpeech();
  speaker.unlock();
  error.value = '';
  note.value = '';
  const version = ++micVersion;
  if (!providers.value?.stt) {
    const Recognizer = dictation();
    if (!Recognizer) return;
    try {
      recognition = new Recognizer();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.onerror = (e) => {
        if (active()) note.value = t('Microphone input unavailable.');
        recognition.onend = null;
        recognition = null;
        clearMic();
      };
      let heard = false;
      recognition.onend = () => {
        recognition = null;
        clearMic();
        if (active() && version === micVersion && heard) void sendTurn();
      };
      recognition.onresult = (e) => {
        if (active() && version === micVersion) {
          draft.value = e.results[0][0].transcript;
          heard = Boolean(draft.value.trim());
        }
      };
      recognition.start();
      mic.value = true;
      stopClipTimer = setTimeout(() => recognition?.stop(), 30000);
    } catch {
      abortMic();
      note.value = t('Microphone input unavailable.');
    }
    return;
  }
  micPending.value = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: false,
    });
    if (!active() || version !== micVersion) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    micStream = stream;
    const mime = [
      'audio/webm;codecs=opus',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mime) throw Error(t('Microphone input unavailable.'));
    const recording = new MediaRecorder(stream, {
      mimeType: mime,
      audioBitsPerSecond: 64000,
    });
    recorder = recording;
    const chunks = [];
    recording.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recording.onerror = () => {
      abortMic();
      if (active()) note.value = t('Microphone input unavailable.');
    };
    recording.onstop = async () => {
      clearMic();
      recorder = null;
      if (!active() || version !== micVersion) return;
      micPending.value = true;
      try {
        clipAbort = new AbortController();
        const { text } = await api(callPath() + '/transcribe', {
          method: 'POST',
          body: new Blob(chunks, { type: mime }),
          signal: clipAbort.signal,
        });
        if (active() && version === micVersion) {
          draft.value = text;
          await sendTurn();
        }
      } catch (e) {
        if (active() && version === micVersion) error.value = e.message;
      } finally {
        if (version === micVersion) micPending.value = false;
      }
    };
    recording.start();
    micPending.value = false;
    mic.value = true;
    stopClipTimer = setTimeout(() => {
      if (recording.state === 'recording') recording.stop();
    }, 30000);
  } catch (e) {
    if (version === micVersion) {
      abortMic();
      if (active())
        note.value = e.message || t('Microphone input unavailable.');
    }
  }
}
function localEnd() {
  stopPayment();
  clearInterval(timer);
  hosted?.close();
  hosted = null;
  sendAbort?.abort();
  stopSpeech();
  abortMic();
  stopCamera();
  stopAvatar?.();
  stopAvatar = null;
  speaker?.dispose();
  speaker = null;
  pendingTurn = null;
}
async function closeSaved(id) {
  return commitSession('/api/v1/me/calls/' + id + '/end', {}, true);
}
async function end() {
  if (finishPromise) return finishPromise;
  localEnd();
  stage.value = 'ending';
  const id = session.value?.id;
  finishPromise = (async () => {
    try {
      if (id) await closeSaved(id);
      session.value = null;
      stage.value = 'ended';
      emit('ended', { callId: id, personaId: props.persona.id });
    } catch (e) {
      if (live) {
        stage.value = 'ended';
        error.value = e.message;
      }
    } finally {
      finishPromise = null;
    }
  })();
  return finishPromise;
}
function leave() {
  localEnd();
  if (session.value?.id && !finishPromise)
    void closeSaved(session.value.id).catch(() => {});
}
function pageHidden() {
  if (stage.value === 'live' || stage.value === 'starting') {
    leave();
    session.value = null;
    stage.value = 'ended';
    messages.value = [];
    draft.value = '';
  }
}
function walletChanged() {
  stopPayment();
  if (stage.value === 'live' || stage.value === 'starting') {
    leave();
    lifetime.abort();
    stage.value = 'ended';
    needsLogin.value = true;
    messages.value = [];
    draft.value = '';
    error.value = t('Wallet changed. Reconnect to call.');
    session.value = null;
  }
}
onMounted(() => {
  speaker = createCallSpeaker();
  try {
    stopAvatar = animatePortrait(
      avatarCanvas.value,
      avatarVideo.value,
      props.persona,
      () => speaker.mouth(),
    );
  } catch {}
  void configure();
  window.addEventListener('pagehide', pageHidden);
  for (const event of ['accountsChanged', 'chainChanged'])
    window.ethereum?.on?.(event, walletChanged);
});
onBeforeUnmount(() => {
  live = false;
  leave();
  lifetime.abort();
  window.removeEventListener('pagehide', pageHidden);
  for (const event of ['accountsChanged', 'chainChanged'])
    window.ethereum?.removeListener?.(event, walletChanged);
});
</script>

<template>
  <section class="analyst-call" :aria-label="persona.name">
    <header>
      <strong>{{ persona.name }}</strong>
      <span>{{ stage === 'live' ? clock : t('Avatar call') }}</span>
      <button
        v-if="
          stage === 'ready' ||
          stage === 'starting' ||
          (stage === 'ended' && !session)
        "
        :aria-label="t('Close')"
        @click="emit('ended')"
      >
        ×
      </button>
    </header>
    <div class="portrait">
      <canvas ref="avatarCanvas" aria-hidden="true"></canvas>
      <video
        ref="avatarVideo"
        autoplay
        muted
        playsinline
        :aria-label="persona.name"
        :class="{ ready: avatarReady }"
        @playing="avatarReady = true"
      ></video>
      <video
        v-if="providers?.avatar"
        ref="bridgeVideo"
        autoplay
        muted
        playsinline
        :aria-label="persona.name"
        :class="{ ready: bridgeReady }"
        @playing="bridgeReady = Boolean(bridgeVideo?.srcObject)"
      ></video>
      <video
        v-show="cameraStream"
        class="self"
        data-analyst-webcam
        ref="selfVideo"
        autoplay
        muted
        playsinline
        :aria-label="t('Your camera')"
      ></video>
    </div>
    <div v-if="quote" class="call-quote">
      <strong>
        {{ displayPrice(Number(quote.offer.accepts[0].amount)) }} ·
        {{ quote.offer.seconds }} s
      </strong>
      <small>
        {{ quote.offer.accepts[0].network }} ·
        {{ quote.offer.accepts[0].asset }} · {{ quote.offer.buyer }} →
        {{ quote.offer.accepts[0].payTo }}
      </small>
      <button :disabled="paying" @click="authorizeInterval">
        {{ t('Approve payment') }}
      </button>
      <button @click="stopPayment">{{ t('Cancel') }}</button>
      <label v-if="pairing">
        <span translate="no">WalletConnect</span>
        <input readonly :value="pairing" @focus="$event.target.select()" />
      </label>
    </div>
    <template v-if="stage === 'ready' || stage === 'starting'">
      <p>{{ persona.description }}</p>
      <small v-if="providers?.billing?.mode === 'x402'">
        x402 · {{ providers.billing.seconds }} s
      </small>
      <small
        v-else-if="
          providers?.billing?.mode === 'free' ||
          (providers && !providers.billing)
        "
      >
        {{ t('Free preview · conversation saved to your private history.') }}
      </small>
      <label>
        <input v-model="cameraOnStart" type="checkbox" />
        {{ t('Start with camera') }}
      </label>
      <p v-if="providers?.billing?.mode === 'disabled'" role="status">
        {{ t('Call unavailable.') }}
      </p>
      <p v-if="providers && !providers.llm" role="status">
        {{ t('Configure the language model on the Arena server.') }}
      </p>
      <button v-if="!providers && error" @click="configure">
        {{ t('Retry') }}
      </button>
      <button
        v-else
        :disabled="
          stage === 'starting' ||
          !!quote ||
          paying ||
          !providers ||
          providers.billing?.mode === 'disabled' ||
          (!providers.llm && !needsLogin)
        "
        @click="start"
      >
        {{ needsLogin ? t('Wallet sign-in') : t('Start call') }}
      </button>
    </template>
    <template v-if="stage === 'live'">
      <small v-if="billing?.mode === 'x402'">
        x402 · {{ displayPrice(billing.totalUsdMicros) }} · {{ remaining }} s
      </small>
      <button
        v-if="billing?.mode === 'x402' && !quote"
        :disabled="paying"
        @click="renew"
      >
        {{ t('Extend call') }}
      </button>
      <small v-else-if="billing?.mode !== 'x402'">
        {{ t('Free preview') }} · {{ clock }} ·
        {{
          formatNumber(0, {
            style: 'currency',
            currency: 'USD',
            currencyDisplay: 'code',
          })
        }}
      </small>
      <div class="devices">
        <button
          :disabled="billing?.mode === 'x402' && !remaining"
          @click="cameraStream ? stopCamera() : startCamera()"
        >
          {{ cameraStream ? t('Turn camera off') : t('Turn camera on') }}
        </button>
        <label>
          <input type="checkbox" v-model="voiceEnabled" />
          {{ t('Voice playback') }}
        </label>
        <label v-if="cameraStream && providers?.vision">
          <input type="checkbox" v-model="shareVision" />
          {{ t('Share camera frame with each question') }}
        </label>
        <slot name="gestures" :video="selfVideo" :stream="cameraStream" />
      </div>
      <ol ref="transcript" role="log" aria-live="polite">
        <li v-for="(msg, i) in messages" :key="i">
          <strong>
            {{ msg.role === 'assistant' ? persona.name : t('You') }}
          </strong>
          {{ msg.content }}
        </li>
      </ol>
      <form @submit.prevent="sendTurn">
        <input
          v-model="draft"
          maxlength="4000"
          :aria-label="t('Message')"
          :placeholder="t('Message')"
          :disabled="
            (billing?.mode === 'x402' && !remaining) ||
            busy ||
            mic ||
            micPending
          "
        />
        <button
          :disabled="
            (billing?.mode === 'x402' && !remaining) ||
            busy ||
            mic ||
            micPending ||
            !draft.trim()
          "
        >
          {{ busy ? t('Thinking…') : t('Send') }}
        </button>
      </form>
      <footer>
        <button
          v-if="canSpeak"
          :disabled="
            (billing?.mode === 'x402' && !remaining) || busy || micPending
          "
          @click="record"
        >
          {{ mic ? t('Finish speaking') : t('Talk') }}
        </button>
        <button
          v-if="lastAnswer && voiceEnabled"
          :disabled="
            (billing?.mode === 'x402' && !remaining) ||
            busy ||
            mic ||
            micPending
          "
          @click="
            speaker.unlock();
            speak(lastAnswer);
          "
        >
          {{ t('Replay voice') }}
        </button>
        <button @click="end">{{ t('End call') }}</button>
      </footer>
    </template>
    <p v-if="note" role="status">{{ note }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <button v-if="stage === 'ended' && session" @click="end">
      {{ t('Retry') }}
    </button>
  </section>
</template>

<style scoped>
.analyst-call {
  width: min(100%, 360px);
  box-sizing: border-box;
  color: var(--text-primary, #dbefee);
  background: #0b171de8;
  border: 1px solid #456067;
  font: 500 11px/1.4 var(--font-sans, Inter, sans-serif);
  padding: 7px;
  display: grid;
  gap: 6px;
  box-shadow: 0 4px 20px #0006;
}
header,
footer,
.devices,
form {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
  border-bottom: 1px solid #385356;
  padding-bottom: 4px;
  font-family: var(--font-mono, monospace);
}
header span,
small {
  color: #a9c5bf;
}
header strong {
  font-size: 13px;
}
.portrait {
  position: relative;
  aspect-ratio: 12/7;
  background: #102531;
  overflow: hidden;
  border: 1px solid #304a50;
}
.portrait canvas,
.portrait video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.portrait video:not(.self) {
  opacity: 0;
}
.portrait video.ready {
  opacity: 1;
}
.portrait .self {
  inset: auto 5px 5px auto;
  width: 28%;
  height: 34%;
  border: 1px solid #92b5ac;
  transform: scaleX(-1);
}
ol {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 115px;
  overflow: auto;
  user-select: text;
}
li {
  padding: 3px 0;
  border-top: 1px solid #293c41;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
p {
  margin: 0;
}
label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
input[type='text'],
input:not([type]),
button {
  font: inherit;
  border: 1px solid #4d6769;
  background: #16292d;
  color: inherit;
  padding: 4px 7px;
}
form input {
  min-width: 0;
  flex: 1;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
footer button:last-child {
  margin-left: auto;
  border-color: #835c5f;
}
[role='alert'] {
  color: #ffd3b9;
}
</style>
