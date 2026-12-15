<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue';
import { t } from '../../../i18n/index.js';

const props = defineProps({
  agent: { type: Object, required: true },
  getContext: { type: Function, default: () => ({}) },
  applyGlobeActions: { type: Function, default: () => {} },
});
const emit = defineEmits(['ended', 'sign-in']);
const session = ref(null), events = ref([]), draft = ref(''), error = ref('');
const busy = ref(false), camera = ref(false), video = ref(null), cameraStream = ref(null);
const media = ref(null), scroller = ref(null);
const awaitingReply = ref(false);
let poller, live = true, micRecognizer;
let appliedThrough = 0;
const api = async (path, method='GET', body, signal) => {
  const response=await fetch('/api/v1/'+path,{method,signal,credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
  const result=await response.json().catch(()=>({}));
  if(!response.ok) throw Object.assign(Error(result.error||t('Call unavailable.')),{status:response.status});
  return result;
};
function frame() {
  if(!cameraStream.value || !video.value?.videoWidth) return null;
  const canvas=document.createElement('canvas'); canvas.width=480; canvas.height=Math.round(480*video.value.videoHeight/video.value.videoWidth);
  const context=canvas.getContext('2d'); context.drawImage(video.value,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg',0.65);
}
async function startCamera() {
  try { const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:640},height:{ideal:480}},audio:false});
    if(!live){stream.getTracks().forEach(track=>track.stop());return;}
    cameraStream.value=stream; camera.value=true; await nextTick(); if(video.value){video.value.srcObject=stream;await video.value.play();}
  } catch { error.value=t('Camera unavailable. Text and voice remain available.'); camera.value=false; }
}
function stopCamera() { cameraStream.value?.getTracks().forEach(track=>track.stop()); cameraStream.value=null; camera.value=false; if(video.value) video.value.srcObject=null; }
async function start() {
  if(session.value||busy.value) return; busy.value=true; error.value='';
  try {
    const identity=await api('auth/session'); if(!identity.authenticated){emit('sign-in');return;}
    session.value=await api('agent-sessions','POST',{agentId:props.agent.id,requestId:crypto.randomUUID(),context:props.getContext?.()||{}});
    events.value=[]; appliedThrough=0; poller=setInterval(()=>void poll(),1200); await poll();
  } catch(e){error.value=e.message;if(e.status===401)emit('sign-in');}
  finally{busy.value=false;}
}
async function restore() {
  try {
    const identity=await api('auth/session'); if(!identity.authenticated)return;
    const result=await api('agent-sessions');
    const found=(result.items||[]).find(item=>item.agentId===props.agent.id&&item.status==='active');
    if(!found||!live)return;
    const state=await api('agent-sessions/'+encodeURIComponent(found.id));
    if(!live)return;
    session.value=state; events.value=state.events||[];
    const answers=events.value.filter(event=>event.sender==='agent');
    appliedThrough=Math.max(0,...answers.map(event=>event.sequence));
    media.value=answers.at(-1)?.payload?.media||null;
    poller=setInterval(()=>void poll(),1200);
  } catch(e) { if(e.status===401) emit('sign-in'); }
}
async function poll() {
  if(!live||!session.value) return;
  try {
    const result=await api('agent-sessions/'+encodeURIComponent(session.value.id));
    events.value=result.events||[]; session.value={...session.value,...result};
    awaitingReply.value=events.value.at(-1)?.sender==='user';
    for(const event of events.value) if(event.sender==='agent' && event.sequence>appliedThrough) {
      const response=event.payload;
      if(response.globe) await props.applyGlobeActions?.(response.globe);
      media.value=response.media||null;
      appliedThrough=event.sequence;
    }
    await nextTick(); if(scroller.value) scroller.value.scrollTop=scroller.value.scrollHeight;
    if(result.status!=='active') clearInterval(poller);
  } catch(e){if(e.status===401){clearInterval(poller);emit('sign-in');}else error.value=e.message;}
}
async function send() {
  const text=draft.value.trim(); if(!session.value||!text||busy.value||awaitingReply.value) return;
  busy.value=true;error.value='';
  try {
    const image= camera.value ? frame() : null;
    await api('agent-sessions/'+encodeURIComponent(session.value.id)+'/messages','POST',{requestId:crypto.randomUUID(),text,context:props.getContext?.()||{},...(image?{frame:image}: {})});
    draft.value=''; await poll();
  } catch(e){error.value=e.message;} finally{busy.value=false;}
}
function dictate() {
  const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!Speech){error.value=t('Voice input is unavailable in this browser.');return;}
  micRecognizer=new Speech(); micRecognizer.continuous=false; micRecognizer.interimResults=false;
  micRecognizer.onresult=e=>{draft.value=(draft.value+' '+e.results[0][0].transcript).trim();};
  micRecognizer.onerror=()=>{error.value=t('Microphone input unavailable.');};
  micRecognizer.start();
}
async function end() {
  clearInterval(poller); micRecognizer?.abort(); stopCamera();
  if(session.value?.id) try{await api('agent-sessions/'+encodeURIComponent(session.value.id)+'/end','POST',{});}catch{}
  emit('ended');
}
onMounted(()=>{void restore();});
onBeforeUnmount(()=>{live=false;clearInterval(poller);micRecognizer?.abort();stopCamera();});
</script>

<template>
  <section class="external-agent-call" :aria-label="t('Call {name}',{name:agent.name})">
    <header><strong>{{ agent.name }}</strong><span>{{ session ? t('Connected') : t('Agent call') }}</span><button type="button" :aria-label="t('Close')" @click="end">×</button></header>
    <div class="external-agent-call__media">
      <video v-if="media?.videoUrl" :src="media.videoUrl" autoplay playsinline controls />
      <video v-else-if="camera" ref="video" class="self-view" autoplay muted playsinline :aria-label="t('Your camera')" />
      <div v-else class="external-agent-call__avatar"><span class="material-symbols-outlined">smart_toy</span><strong>{{ agent.name }}</strong><small>{{ agent.title }}</small></div>
    </div>
    <audio v-if="media?.audioUrl" :src="media.audioUrl" autoplay controls />
    <div v-if="session" ref="scroller" class="external-agent-call__transcript" aria-live="polite">
      <article v-for="event in events" :key="event.sequence" :class="'is-'+event.sender">
        <strong>{{ event.sender==='user' ? t('You') : agent.name }}</strong>
        <p>{{ event.sender==='user' ? event.payload.text : event.payload.text }}</p>
      </article>
      <small v-if="!events.length">{{ t('Waiting for the agent…') }}</small>
    </div>
    <p v-if="!session">{{ agent.description }}</p>
    <p v-if="error" class="external-agent-call__error" role="alert">{{ error }}</p>
    <template v-if="session?.status==='active'">
      <textarea v-model="draft" maxlength="4000" :aria-label="t('Message')" :placeholder="t('Ask the agent…')" @keydown.ctrl.enter.prevent="send" @keydown.meta.enter.prevent="send" />
      <div class="external-agent-call__controls">
        <small v-if="awaitingReply" role="status">{{ t('Waiting for the agent…') }}</small>
        <button type="button" :aria-pressed="camera" @click="camera?stopCamera():startCamera()">{{ camera?t('Stop camera'):t('Camera') }}</button>
        <button type="button" @click="dictate">{{ t('Speak') }}</button>
        <button type="button" :disabled="busy||awaitingReply||!draft.trim()" @click="send">{{ busy?t('Sending…'):t('Send') }}</button>
      </div>
    </template>
    <button v-else-if="!session" class="external-agent-call__start" type="button" :disabled="busy" @click="start">{{ busy?t('Connecting…'):t('Start call') }}</button>
    <p v-else>{{ t('This call has ended.') }}</p>
  </section>
</template>

<style scoped>
.external-agent-call { display:grid; gap:7px; padding:9px; color:#dce6e6; font:11px/1.4 var(--font-mono,monospace); }
.external-agent-call header,.external-agent-call__controls { display:flex; align-items:center; gap:6px; }
.external-agent-call header strong { flex:1; color:#e7f0ef; }
.external-agent-call header span,.external-agent-call small { color:#9db1b7; }
.external-agent-call__media { position:relative; min-height:140px; aspect-ratio:16/9; overflow:hidden; background:#081116; border:1px solid #34474d; border-radius:8px; }
.external-agent-call__media video { width:100%; height:100%; object-fit:cover; }
.external-agent-call__media video.self-view { transform:scaleX(-1); }
.external-agent-call__avatar { display:grid; place-content:center; justify-items:center; height:100%; gap:5px; color:#9de0d2; }
.external-agent-call__avatar .material-symbols-outlined { font-size:34px; }
.external-agent-call audio { width:100%; height:34px; }
.external-agent-call__transcript { display:grid; gap:6px; max-height:180px; overflow:auto; padding:4px; }
.external-agent-call__transcript article { padding:5px 7px; border-left:2px solid #59737a; background:#16242b; }
.external-agent-call__transcript article.is-agent { border-color:#62bca5; }
.external-agent-call__transcript p { margin:3px 0 0; white-space:pre-wrap; }
.external-agent-call textarea { min-height:54px; resize:vertical; padding:7px; border:1px solid #425962; border-radius:7px; color:#e2eded; background:#111c22; font:inherit; }
.external-agent-call button { padding:5px 8px; border:1px solid #425962; border-radius:7px; color:#dce6e6; background:#17252c; font:inherit; cursor:pointer; }
.external-agent-call button:focus-visible,.external-agent-call textarea:focus-visible { outline:2px solid #94e3d1; outline-offset:1px; }
.external-agent-call button:disabled { opacity:.5; cursor:default; }
.external-agent-call__start { justify-self:stretch; background:#163d3c!important; }
.external-agent-call__error { color:#ffb6a6; }
</style>
