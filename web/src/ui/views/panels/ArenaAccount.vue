<script setup>
import { t, formatNumber } from '../../../i18n/index.js';
import {
  startWalletDiscovery,
  getActiveWalletProvider,
  getActiveWalletInfo,
  setActiveWalletProvider,
} from '../../../arena/walletProviders.js';
import WalletConnectModal from './WalletConnectModal.vue';
import {
  computed,
  reactive,
  ref,
  watch,
  onMounted,
  onBeforeUnmount,
} from 'vue';
const props = defineProps({ path: String });
const emit = defineEmits(['navigate']);
const form = reactive({}),
  error = ref(''),
  busy = ref(false),
  ready = ref(false),
  challenge = ref(null),
  items = ref([]),
  notice = ref('');
const calls = ref([]);
const transcript = ref(null);
const review = ref(null);
const reviewStars = ref(5);
const reviewHash = ref('');
const memory = ref(false);
const launch = ref(null);
const pendingHash = ref('');
const walletModalOpen = ref(false);
const connectingWallet = ref(null);
const modalError = ref('');
const connectedWalletName = ref(getActiveWalletInfo()?.name || '');
const avatarInput = ref(null);
const AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_AVATAR_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_AVATAR_UPLOAD_BYTES = 512 * 1024;
function notifyAccountUpdated(detail) {
  window.dispatchEvent(new CustomEvent('arena:account-updated', { detail }));
}
async function prepareAvatarUpload(file) {
  if (!file || !AVATAR_MIME_TYPES.has(file.type)) {
    throw Error(t('Choose a PNG, JPEG, or WebP image.'));
  }
  if (!file.size) throw Error(t('Image file is empty.'));
  if (file.size > MAX_AVATAR_INPUT_BYTES) {
    throw Error(t('Image must be 5 MB or smaller.'));
  }
  if (typeof document !== 'undefined' && typeof createImageBitmap === 'function') {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      const size = 256;
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext?.('2d');
      if (ctx) {
        const side = Math.min(bitmap.width, bitmap.height);
        const sx = (bitmap.width - side) / 2;
        const sy = (bitmap.height - side) / 2;
        ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
        const targetType = file.type === 'image/png' ? 'image/png' : 'image/webp';
        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, targetType, 0.88),
        );
        if (blob && blob.size > 0 && blob.size <= MAX_AVATAR_UPLOAD_BYTES && AVATAR_MIME_TYPES.has(blob.type)) {
          return { blob, mimeType: blob.type };
        }
      }
    } catch {
      // Fall back to uploading the original file below.
    } finally {
      bitmap?.close?.();
    }
  }
  if (file.size > MAX_AVATAR_UPLOAD_BYTES) {
    throw Error(t('Avatar image must be 512 KB or smaller.'));
  }
  return { blob: file, mimeType: file.type };
}
function onAvatarSelected(event) {
  const input = event?.target;
  const file = input?.files?.[0];
  if (input) input.value = '';
  if (!file) return;
  void perform(async (seq) => {
    const { blob, mimeType } = await prepareAvatarUpload(file);
    const res = await fetch('/api/v1/me/avatar', {
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      body: blob,
    });
    const data = await res.json();
    if (!res.ok) {
      throw Object.assign(Error(data.error || 'Avatar upload failed'), {
        status: res.status,
      });
    }
    if (seq !== generation) return;
    form.avatarUrl = data.avatarUrl;
    notice.value = t('Avatar updated.');
    notifyAccountUpdated({
      authenticated: true,
      address: form.address,
      avatarUrl: data.avatarUrl,
    });
  });
}
async function removeAvatar(seq) {
  await api('me/avatar', 'DELETE');
  if (seq !== generation) return;
  form.avatarUrl = null;
  notice.value = t('Avatar removed.');
  notifyAccountUpdated({
    authenticated: true,
    address: form.address,
    avatarUrl: null,
  });
}
let boundProvider = null;
function bindWalletProvider(provider) {
  if (boundProvider === provider) return;
  if (boundProvider) {
    for (const event of ['accountsChanged', 'chainChanged'])
      boundProvider.removeListener?.(event, walletChanged);
  }
  boundProvider = provider || null;
  if (boundProvider) {
    for (const event of ['accountsChanged', 'chainChanged'])
      boundProvider.on?.(event, walletChanged);
  }
}
const isAgent = computed(
  () => props.path === '/agents/new' || props.path.startsWith('/my/agents/'),
);
let generation = 0,
  lifetime,
  createKey;
async function api(path, method = 'GET', body, signal) {
  const res = await fetch('/api/v1/' + path, {
    method,
    signal,
    headers: body
      ? {
          'Content-Type': 'application/json',
          ...(path === 'me/agents' && method === 'POST'
            ? { 'Idempotency-Key': createKey }
            : {}),
        }
      : {},
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok)
    throw Object.assign(Error(data.error || 'Request unavailable'), {
      status: res.status,
    });
  return data;
}
const signIn = () => '/sign-in?return=' + encodeURIComponent(props.path);
async function load() {
  const seq = ++generation;
  lifetime?.abort();
  lifetime = new AbortController();
  ready.value = false;
  error.value = '';
  notice.value = '';
  challenge.value = null;
  busy.value = false;
  items.value = [];
  calls.value = []; transcript.value = null; review.value = null; memory.value = false; launch.value = null; pendingHash.value='';
  Object.keys(form).forEach((k) => delete form[k]);
  try {
    const p = props.path;
    if (p === '/agents/new') createKey = crypto.randomUUID();
    if (p !== '/sign-in') {
      const endpoint = p.startsWith('/users/')
        ? p.slice(1)
        : p === '/account'
          ? 'me'
          : p === '/agents/new'
            ? 'me'
            : 'me/agents' + p.slice('/my/agents'.length);
      const data = await api(endpoint, 'GET', undefined, lifetime.signal);
      if (seq !== generation) return;
      const wallet = getActiveWalletProvider();
      if (!p.startsWith('/users/') && wallet) {
        bindWalletProvider(wallet);
        const session = await api(
          'auth/session',
          'GET',
          undefined,
          lifetime.signal,
        );
        const [addresses, chain] = await Promise.all([
          wallet.request({ method: 'eth_accounts' }),
          wallet.request({ method: 'eth_chainId' }),
        ]);
        if (seq !== generation) return;
        if (
          chain !== (session.chainId || '0x89') ||
          addresses[0]?.toLowerCase() !== session.address
        ) {
          await invalidate();
          return;
        }
      }
      if (p === '/agents/new')
        Object.assign(form, {
          name: '',
          description: '',
          specialties: '',
          avatar: '',
          personality: '',
        });
      else if (p === '/my/agents') items.value = data.items;
      else Object.assign(form, data, { public: !!data.public });
      if(p==='/account'){
        const archive=await api('me/calls','GET',undefined,lifetime.signal);
        if(seq!==generation)return;
        calls.value=archive.items;memory.value=archive.memoryEnabled;
      }
      if(p.startsWith('/my/agents/')){
        const state=await api('me/agents/'+form.id+'/launch','GET',undefined,lifetime.signal);
        if(seq!==generation)return;
        launch.value=state;pendingHash.value=state.txHash||'';
      }
    }
    ready.value = true;
  } catch (e) {
    if (seq !== generation) return;
    if (e.status === 401) emit('navigate', signIn(), true);
    else error.value = e.message;
  }
}
watch(() => props.path, load, { immediate: true });
async function perform(fn) {
  if (busy.value) return;
  const seq = generation;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    await fn(seq);
  } catch (e) {
    if (seq === generation)
      error.value = e.code === 4001 ? 'Wallet request declined.' : e.message;
  } finally {
    if (seq === generation) busy.value = false;
  }
}
function openWalletModal() {
  modalError.value = '';
  connectingWallet.value = null;
  walletModalOpen.value = true;
}
function closeWalletModal() {
  walletModalOpen.value = false;
  connectingWallet.value = null;
  modalError.value = '';
}
async function connectWithWallet(walletOption) {
  if (busy.value) return;
  const seq = generation;
  busy.value = true;
  error.value = '';
  notice.value = '';
  modalError.value = '';
  connectingWallet.value = walletOption;
  try {
    const wallet = walletOption.provider;
    if (!wallet)
      throw Error('Open this page with an Ethereum wallet to sign in.');
    const [address] = await wallet.request({ method: 'eth_requestAccounts' });
    const chainId = await wallet.request({ method: 'eth_chainId' });
    if (seq !== generation) return;
    setActiveWalletProvider(wallet, walletOption);
    bindWalletProvider(wallet);
    connectedWalletName.value = walletOption.name;
    const result = await api('auth/challenges', 'POST', { address, chainId });
    if (seq === generation) {
      challenge.value = { ...result, address, chainId };
      closeWalletModal();
    }
  } catch (e) {
    if (seq === generation) {
      const msg = e.code === 4001 ? 'Wallet request declined.' : e.message;
      modalError.value = msg;
      error.value = msg;
    }
  } finally {
    if (seq === generation) busy.value = false;
  }
}
async function sign(seq) {
  const wallet = getActiveWalletProvider();
  if (!wallet) throw Error('Connect your wallet to sign in.');
  const c = challenge.value;
  const encoded =
    '0x' +
    Array.from(new TextEncoder().encode(c.message), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  const signature = await wallet.request({
    method: 'personal_sign',
    params: [encoded, c.address],
  });
  if (seq !== generation) return;
  const [addresses, chain] = await Promise.all([
    wallet.request({ method: 'eth_accounts' }),
    wallet.request({ method: 'eth_chainId' }),
  ]);
  if (seq !== generation) return;
  challenge.value = null;
  if (
    chain !== c.chainId ||
    addresses[0]?.toLowerCase() !== c.address.toLowerCase()
  )
    throw Error('Wallet changed. Connect again.');
  await api('auth/sessions', 'POST', { id: c.id, signature });
  if (seq !== generation) return;
  notifyAccountUpdated({ authenticated: true, address: c.address });
  const dest = new URLSearchParams(location.search).get('return');
  emit(
    'navigate',
    /^\/(account|data|agents\/new|calls\/[\w-]+|my\/agents(?:\/[\w-]+)?)$/.test(dest)
      ? dest
      : '/account',
    true,
  );
}
async function save(seq) {
  const p = props.path,
    create = p === '/agents/new';
  const result = await api(
    isAgent.value ? 'me/agents' + (create ? '' : '/' + form.id) : 'me',
    create ? 'POST' : 'PATCH',
    { ...form },
  );
  if (seq !== generation) return;
  if (create) emit('navigate', '/my/agents/' + result.id, true);
  else {
    form.revision = result.revision;
    notice.value = t('Saved.');
  }
}
async function openChat(seq,id){
  review.value=null;
  if(transcript.value?.id===id){transcript.value=null;return;}
  const [result,status]=await Promise.all([
    api('me/calls/'+id,'GET',undefined,lifetime.signal),
    api('me/calls/'+id+'/review','GET',undefined,lifetime.signal)
  ]);
  if(seq===generation){
    transcript.value=result;review.value=status;reviewStars.value=status.stars||5;reviewHash.value=status.txHash||'';
  }
}
async function checkPayment(seq,id,requestId) {
  try{await api('me/calls/'+id+'/reconcile','POST',{requestId},lifetime.signal);}
  finally{
    const result=await api('me/calls/'+id,'GET',undefined,lifetime.signal);
    if(seq===generation && transcript.value?.id===id)transcript.value=result;
  }
}
function usd(micros){return Number.isSafeInteger(micros)?formatNumber(micros/1e6,{style:'currency',currency:'USD',maximumFractionDigits:6}):'—';}
async function confirmReview(seq){
  const state=await api('me/calls/'+transcript.value.id+'/review/receipt','POST',{txHash:reviewHash.value.trim()});
  if(seq===generation)review.value=state;
}
async function rateCall(seq){
  const wallet=getActiveWalletProvider();
  if(!wallet)throw Error('Connect your wallet to rate this call.');
  const endpoint='me/calls/'+transcript.value.id+'/review';
  const [addresses,chainId]=await Promise.all([wallet.request({method:'eth_accounts'}),wallet.request({method:'eth_chainId'})]);
  if(seq!==generation)return;
  if(Number(chainId)!==review.value.chainId)throw Error('Sign in on the registered character’s network.');
  const {transaction}=await api(endpoint,'POST',{stars:reviewStars.value});
  if(seq!==generation)return;
  if(addresses[0]?.toLowerCase()!==transaction.from || chainId!==transaction.chainId)throw Error('Wallet changed. Reopen this call.');
  const txHash=await wallet.request({method:'eth_sendTransaction',params:[transaction]});
  if(seq===generation)reviewHash.value=txHash;
  const state=await api(endpoint+'/receipt','POST',{txHash});
  if(seq===generation)review.value=state;
}
async function saveMemory(seq){
  const result=await api('me/memory','PATCH',{enabled:!memory.value});
  if(seq===generation)memory.value=result.enabled;
}
async function checkRegistration(seq){
  const state=await api('me/agents/'+form.id+'/launch/receipt','POST',{txHash:pendingHash.value.trim()});
  if(seq===generation)launch.value={...launch.value,...state};
}
async function registerCharacter(seq){
  const wallet=getActiveWalletProvider();
  if(!wallet)throw Error('Connect your wallet to register.');
  const [addresses,chainId]=await Promise.all([wallet.request({method:'eth_accounts'}),wallet.request({method:'eth_chainId'})]);
  if(seq!==generation)return;
  if(Number(chainId)!==launch.value.chainId)throw Error('Sign in on the registry network shown below.');
  const {transaction}=await api('me/agents/'+form.id+'/launch','POST',{revision:form.revision});
  if(seq!==generation)return;
  if(!transaction || addresses[0]?.toLowerCase()!==transaction.from || chainId!==transaction.chainId)throw Error('Wallet changed. Reopen this draft.');
  const id=form.id;
  const txHash=await wallet.request({method:'eth_sendTransaction',params:[transaction]});
  // Record the hash even if the user navigated away while the wallet was open.
  if(seq===generation)pendingHash.value=txHash;
  const state=await api('me/agents/'+id+'/launch/receipt','POST',{txHash});
  if(seq===generation)launch.value={...launch.value,...state};
}
async function invalidate() {
  if (props.path.startsWith('/users/')) return;
  ++generation;
  challenge.value = null;
  busy.value = false;
  ready.value = false;
  try {
    await api('auth/session', 'DELETE');
    notifyAccountUpdated({ authenticated: false, address: '', avatarUrl: null });
    if (props.path === '/sign-in') await load();
    else emit('navigate', signIn(), true);
  } catch (e) {
    error.value = e.message;
  }
}
function walletChanged() {
  if (props.path !== '/sign-in' || challenge.value) void invalidate();
}
onMounted(() => {
  startWalletDiscovery();
  bindWalletProvider(getActiveWalletProvider());
});
onBeforeUnmount(() => {
  generation++;
  lifetime?.abort();
  bindWalletProvider(null);
});
</script>
<template>
  <p v-if="error" role="alert">
    {{ error }}
    <button v-if="!ready" @click="load">{{ t('Retry') }}</button>
  </p>
  <p v-if="!ready && !error" role="status">{{ t('Loading…') }}</p>
  <template v-if="ready">
    <template v-if="path === '/sign-in'">
      <p>
        {{
          t('Sign in with your Ethereum wallet.')
        }}
      </p>
      <p v-if="challenge && connectedWalletName">
        {{ connectedWalletName }} · <code>{{ challenge.address }}</code>
      </p>
      <pre v-if="challenge">{{ challenge.message }}</pre>
      <button v-if="!challenge" :disabled="busy" @click="openWalletModal">
        {{ t('Connect wallet') }}
      </button>
      <template v-else>
        <button :disabled="busy" @click="perform(sign)">
          {{ t('Sign challenge') }}
        </button>
        <button type="button" :disabled="busy" @click="openWalletModal">
          {{ t('Switch wallet') }}
        </button>
      </template>
      <WalletConnectModal
        :open="walletModalOpen"
        :connecting-wallet="connectingWallet"
        :connect-error="modalError"
        @close="closeWalletModal"
        @select="connectWithWallet"
      />
    </template>
    <template v-else-if="path === '/my/agents'">
      <a href="/agents/new">{{ t('Create an agent') }}</a>
      <p v-if="!items.length">{{ t('No private drafts yet.') }}</p>
      <ul>
        <li v-for="d in items" :key="d.id">
          <a :href="'/my/agents/' + d.id">{{ d.name }}</a>
        </li>
      </ul>
    </template>
    <template v-else-if="path.startsWith('/users/')">
      <div class="arena-profile-header">
        <img
          v-if="form.avatarUrl"
          class="arena-profile-avatar__img"
          :src="form.avatarUrl"
          width="48"
          height="48"
          alt=""
        />
        <h3>{{ form.name || t('Operator') }}</h3>
      </div>
      <p>{{ form.bio }}</p>
      <p v-if="!form.agents?.length">{{ t('No published agents yet.') }}</p>
      <ul v-else><li v-for="agent in form.agents" :key="agent.id"><a :href="'/agents/'+agent.id">{{agent.name}}</a></li></ul>
    </template>
    <form v-else @submit.prevent="perform(save)">
      <p v-if="!isAgent" class="arena-profile-address">{{ form.address }}</p>
      <div v-if="!isAgent" class="arena-profile-avatar">
        <img
          v-if="form.avatarUrl"
          class="arena-profile-avatar__img"
          :src="form.avatarUrl"
          width="56"
          height="56"
          alt=""
        />
        <span
          v-else
          class="arena-profile-avatar__img arena-profile-avatar__fallback"
          aria-hidden="true"
        >
          {{ (form.address || '').slice(-2).toUpperCase() || '0X' }}
        </span>
        <div class="arena-profile-avatar__actions">
          <span class="arena-profile-avatar__title">{{ t('Profile avatar') }}</span>
          <div class="arena-profile-avatar__buttons">
            <input
              ref="avatarInput"
              class="arena-profile-avatar__input"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              :aria-label="t('Upload avatar')"
              :disabled="busy"
              @change="onAvatarSelected"
            />
            <button
              type="button"
              :disabled="busy"
              @click="avatarInput?.click()"
            >
              {{ form.avatarUrl ? t('Change avatar') : t('Upload avatar') }}
            </button>
            <button
              v-if="form.avatarUrl"
              type="button"
              :disabled="busy"
              @click="perform(removeAvatar)"
            >
              {{ t('Remove') }}
            </button>
          </div>
          <small class="arena-profile-avatar__hint">{{ t('PNG, JPEG, or WebP') }}</small>
        </div>
      </div>
      <label>
        {{ isAgent ? t('Agent name') : t('Display name') }}
        <input v-model="form.name" maxlength="80" :required="isAgent" />
      </label>
      <template v-if="isAgent">
        <label>
          {{ t('Description') }}
          <textarea v-model="form.description" maxlength="1000" required />
        </label>
        <label>
          {{ t('Avatar URL') }}
          <input
            v-model="form.avatar"
            type="url"
            maxlength="500"
            pattern="https://.*"
          />
        </label>
        <label>
          {{ t('Specialties') }}
          <input v-model="form.specialties" maxlength="240" required />
        </label>
        <label>{{ t('Personality') }}<textarea v-model="form.personality" maxlength="1200" /></label>
        <section>
          <h3>{{ t('Public card preview') }}</h3>
          <img
            v-if="form.avatar?.startsWith('https://')"
            :src="form.avatar"
            width="48"
            height="48"
            alt=""
            referrerpolicy="no-referrer"
          />
          <strong>{{ form.name }}</strong>
          <p>{{ form.description }}</p>
          <small>{{ form.specialties }}</small>
        </section>
      </template>
      <template v-else>
        <label>
          {{ t('Bio') }}
          <textarea v-model="form.bio" maxlength="600" />
        </label>
        <label>
          <input v-model="form.public" type="checkbox" />
          {{ t('Show my public profile') }}
        </label>
      </template>
      <button :disabled="busy">
        {{ isAgent ? t('Save private draft') : t('Save profile') }}
      </button>
      <span role="status">{{ notice }}</span>
    </form>
    <section v-if="launch">
      <h3 translate="no">ERC-8004</h3>
      <p v-if="launch.status==='registered'"><a :href="'/agents/'+form.id">{{t('Public profile')}}</a> · #{{launch.registry.agentId}}</p>
      <p v-else-if="!launch.available">{{ t('Registry unavailable.') }}</p>
      <template v-else>
        <p>{{launch.network}} · <code>{{launch.identityRegistry}}</code></p>
        <p>{{t('Registration publishes your saved card on-chain. Your wallet shows the network fee.') }}</p>
        <button v-if="!pendingHash" :disabled="busy" @click="perform(registerCharacter)">{{ t('Register character') }}</button>
        <label>{{t('Transaction hash')}}<input v-model="pendingHash" maxlength="66" autocomplete="off" spellcheck="false"></label>
        <button v-if="pendingHash" :disabled="busy" @click="perform(checkRegistration)">{{t('Check registration')}}</button>
        <small v-if="launch.status==='pending'">{{t('Pending')}}</small>
      </template>
    </section>
    <template v-if="path === '/account'">
      <section>
        <h3>{{t('Private chat history')}}</h3>
        <label><input type="checkbox" :checked="memory" :disabled="busy" @change="$event.target.checked=memory;perform(saveMemory)">
          {{t('Let characters recall my earlier questions.')}}
        </label>
        <p v-if="!calls.length">{{ t('No conversations yet.') }}</p>
        <ul><li v-for="call in calls" :key="call.id">
          <button :disabled="busy" @click="perform(seq=>openChat(seq,call.id))">{{call.personaId}} · {{new Date(call.startedAt).toLocaleString()}}</button>
          <ol v-if="transcript?.id===call.id"><li v-for="(message,index) in transcript.messages" :key="index"><strong>{{message.role}}</strong> {{message.content}}</li></ol>
          <section v-if="transcript?.id===call.id && transcript.billing?.mode==='x402'">
            <strong>x402 · {{usd(transcript.billing.totalUsdMicros)}}</strong>
            <div v-for="payment in transcript.billing.pendingPayments" :key="payment.requestId">
              <small>{{t('Payment pending')}} · {{usd(payment.amountUsdMicros)}} · {{payment.transactionId}}</small>
              <button :disabled="busy" @click="perform(seq=>checkPayment(seq,call.id,payment.requestId))">{{t('Refresh')}}</button>
            </div>
          </section>
          <div v-if="transcript?.id===call.id">
            <small v-for="receipt in transcript.computeReceipts" :key="receipt.requestId">
              {{receipt.provider}} · {{receipt.model}} · {{receipt.status}} · {{usd(receipt.providerUsdMicros)}}
            </small>
          </div>
          <div v-if="transcript?.id===call.id && review?.available">
            <label>{{t('ERC-8004 rating')}}
              <select v-model.number="reviewStars" :disabled="busy||!!reviewHash" >
                <option v-for="score in 5" :key="score" :value="score">{{ score }} / 5</option>
              </select>
            </label>
            <button v-if="!reviewHash" :disabled="busy" @click="perform(rateCall)">{{ t('Publish rating on-chain') }}</button>
            <label>{{ t('Transaction hash') }}<input v-model="reviewHash" maxlength="66" :readonly="review.status==='verified'||review.status==='revoked'" spellcheck="false"></label>
            <button v-if="reviewHash" :disabled="busy" @click="perform(confirmReview)">{{t('Check rating')}}</button>
            <small v-if="review.status==='verified'">{{ t('Verified') }}</small>
            <small v-else-if="review.status==='pending'">{{t('Pending')}}</small>
            <small v-else-if="review.status==='revoked'">{{t('Revoked')}}</small>
          </div>
        </li></ul>
      </section>
      <a href="/my/agents">{{ t('My agent drafts') }}</a>
      <a v-if="form.public && form.id" :href="'/users/' + form.id">
        {{ t('Public profile') }}
      </a>
      <button :disabled="busy" @click="perform(invalidate)">
        {{ t('Sign out') }}
      </button>
    </template>
  </template>
</template>
<style scoped>
.arena-profile-header {
  display: flex;
  align-items: center;
  gap: 12px;
}
.arena-profile-address {
  font: 11px/1.4 var(--font-mono, monospace);
  color: #a7bbc1;
  word-break: break-all;
}
.arena-profile-avatar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid rgba(157, 193, 201, 0.24);
  border-radius: 10px;
  background: rgba(14, 22, 28, 0.72);
}
.arena-profile-avatar__img {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
  border: 1px solid rgba(157, 193, 201, 0.36);
  background: #142229;
}
.arena-profile-avatar__fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font: 600 16px/1 var(--font-mono, monospace);
  color: #a6ead5;
  background: linear-gradient(135deg, rgba(49, 211, 223, 0.22), rgba(18, 31, 38, 0.96));
}
.arena-profile-avatar__actions {
  display: grid;
  gap: 5px;
  min-width: 0;
}
.arena-profile-avatar__title {
  font: 600 11px/1.3 var(--font-mono, monospace);
  color: #dce6e6;
}
.arena-profile-avatar__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.arena-profile-avatar__input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.arena-profile-avatar__hint {
  color: #8fa6ac;
  font: 10px/1.3 var(--font-mono, monospace);
}
</style>
