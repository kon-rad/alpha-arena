<script setup>
import { onMounted, reactive, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { usePersonalSourcesStore } from '../../stores/personalSources.js';

const store = usePersonalSourcesStore();
const busy = ref(false);
const notice = ref('');
const errorMsg = ref('');
const showForm = ref(false);

const form = reactive({
  name: '',
  transport: 'api', // 'api' | 's3'
  endpointUrl: 'http://127.0.0.1:8787',
  authMode: 'bearer', // 'none' | 'bearer' | 'api-key'
  secret: '',
  // S3 fields
  s3Endpoint: 'https://<account-id>.r2.cloudflarestorage.com',
  s3Region: 'auto',
  s3Bucket: '',
  s3Prefix: '',
  s3AccessKeyId: '',
  s3SecretAccessKey: '',
  s3ForcePathStyle: true,
  // Player defaults
  renderStyle: 'thumbnail-pin',
  persistence: 'stay',
  cameraBehavior: 'center',
  pinSize: 'md',
  accentColor: '#38bdf8',
});

function resetForm() {
  form.name = '';
  form.endpointUrl = 'http://127.0.0.1:8787';
  form.secret = '';
  form.s3Bucket = '';
  form.s3Prefix = '';
  form.s3AccessKeyId = '';
  form.s3SecretAccessKey = '';
}

async function submitSource() {
  busy.value = true;
  notice.value = '';
  errorMsg.value = '';
  try {
    const payload = {
      name: form.name.trim(),
      transport: form.transport,
      playerConfig: {
        renderStyle: form.renderStyle,
        persistence: form.persistence,
        cameraBehavior: form.cameraBehavior,
        pinSize: form.pinSize,
        accentColor: form.accentColor,
      },
    };
    if (form.transport === 'api') {
      payload.endpointUrl = form.endpointUrl.trim();
      payload.authMode = form.authMode;
      if (form.authMode !== 'none' && form.secret.trim()) {
        payload.secret = form.secret.trim();
      }
    } else {
      payload.endpointUrl = form.s3Endpoint.trim();
      payload.authMode = 's3-sigv4';
      payload.s3Config = {
        endpoint: form.s3Endpoint.trim(),
        region: form.s3Region.trim() || 'auto',
        bucket: form.s3Bucket.trim(),
        prefix: form.s3Prefix.trim(),
        accessKeyId: form.s3AccessKeyId.trim(),
        forcePathStyle: form.s3ForcePathStyle,
      };
      payload.secret = form.s3SecretAccessKey.trim();
    }
    await store.createSource(payload);
    resetForm();
    showForm.value = false;
    notice.value = t('Personal data source connected. Toggle it on in DATA LAYERS.');
  } catch (err) {
    errorMsg.value = err?.message || t('Failed to save source');
  } finally {
    busy.value = false;
  }
}

async function runTest(src) {
  busy.value = true;
  notice.value = '';
  errorMsg.value = '';
  try {
    const res = await store.testSource(src.id);
    const count = res?.manifest?.itemCount ?? 0;
    notice.value = `${src.name}: OK (${count} items)`;
  } catch (err) {
    errorMsg.value = `${src.name}: ${err?.message || 'Test failed'}`;
  } finally {
    busy.value = false;
  }
}

async function removeSource(src) {
  busy.value = true;
  notice.value = '';
  errorMsg.value = '';
  try {
    await store.deleteSource(src.id);
    notice.value = t('Removed data source.');
  } catch (err) {
    errorMsg.value = err?.message || t('Delete failed');
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  store.load();
});
</script>

<template>
  <section class="aa-card aa-settings__sec aa-ps-panel">
    <div class="aa-ps-head">
      <div class="aa-settings__eyebrow">03 // {{ t('PERSONAL DATA SOURCES & TIME-MACHINE PLAYER') }}</div>
      <button
        v-if="store.authenticated"
        type="button"
        class="aa-btn aa-btn--sm aa-btn--primary"
        @click="showForm = !showForm"
      >
        {{ showForm ? t('Cancel') : t('+ Connect Source') }}
      </button>
    </div>

    <p class="aa-settings__desc">
      {{ t('Connect your own S3-compatible bucket (S3, R2, MinIO, B2) or self-hosted AGDL v1 API server (such as arena-data for Apple Photos). S3 secret keys are encrypted on the server and never sent to the browser.') }}
    </p>

    <p v-if="!store.authenticated" class="aa-ps-msg">
      {{ t('Sign in with your wallet in Account to configure private personal data layers.') }}
    </p>

    <p v-if="notice" class="aa-ps-msg is-ok" role="status">{{ notice }}</p>
    <p v-if="errorMsg" class="aa-ps-msg is-err" role="alert">{{ errorMsg }}</p>

    <!-- Add Source Form -->
    <form v-if="store.authenticated && showForm" class="aa-ps-form" @submit.prevent="submitSource">
      <div class="aa-ps-grid">
        <label class="aa-ps-field">
          <span>{{ t('Layer Name') }}</span>
          <input v-model="form.name" type="text" required placeholder="Apple Photos Library" />
        </label>
        <label class="aa-ps-field">
          <span>{{ t('Connection Type') }}</span>
          <select v-model="form.transport">
            <option value="api">{{ t('Personal API Server (AGDL v1)') }}</option>
            <option value="s3">{{ t('S3-Compatible Bucket (S3 / R2 / MinIO / B2)') }}</option>
          </select>
        </label>
      </div>

      <template v-if="form.transport === 'api'">
        <div class="aa-ps-grid">
          <label class="aa-ps-field">
            <span>{{ t('Server Endpoint URL') }}</span>
            <input v-model="form.endpointUrl" type="url" required placeholder="http://127.0.0.1:8787" />
          </label>
          <label class="aa-ps-field">
            <span>{{ t('Auth Mode') }}</span>
            <select v-model="form.authMode">
              <option value="bearer">Bearer Token</option>
              <option value="api-key">X-API-Key</option>
              <option value="none">None (Local)</option>
            </select>
          </label>
        </div>
        <label v-if="form.authMode !== 'none'" class="aa-ps-field">
          <span>{{ t('Auth Token / Key') }}</span>
          <input v-model="form.secret" type="password" placeholder="Paste token from arena-data serve" />
        </label>
      </template>

      <template v-else>
        <div class="aa-ps-grid">
          <label class="aa-ps-field">
            <span>{{ t('S3 Endpoint URL') }}</span>
            <input v-model="form.s3Endpoint" type="url" required />
          </label>
          <label class="aa-ps-field">
            <span>{{ t('Region') }}</span>
            <input v-model="form.s3Region" type="text" required placeholder="auto or us-east-1" />
          </label>
          <label class="aa-ps-field">
            <span>{{ t('Bucket') }}</span>
            <input v-model="form.s3Bucket" type="text" required placeholder="my-arena-photos" />
          </label>
          <label class="aa-ps-field">
            <span>{{ t('Prefix (optional)') }}</span>
            <input v-model="form.s3Prefix" type="text" placeholder="apple-photos" />
          </label>
          <label class="aa-ps-field">
            <span>{{ t('Access Key ID') }}</span>
            <input v-model="form.s3AccessKeyId" type="text" required />
          </label>
          <label class="aa-ps-field">
            <span>{{ t('Secret Access Key') }}</span>
            <input v-model="form.s3SecretAccessKey" type="password" required />
          </label>
        </div>
      </template>

      <div class="aa-ps-grid">
        <label class="aa-ps-field">
          <span>{{ t('Render Style') }}</span>
          <select v-model="form.renderStyle">
            <option value="thumbnail-pin">{{ t('Thumbnail Pin') }}</option>
            <option value="dot">{{ t('Dot') }}</option>
            <option value="icon">{{ t('Icon') }}</option>
            <option value="path">{{ t('Path') }}</option>
          </select>
        </label>
        <label class="aa-ps-field">
          <span>{{ t('Playback Persistence') }}</span>
          <select v-model="form.persistence">
            <option value="stay">{{ t('Stay on globe') }}</option>
            <option value="fade">{{ t('Fade out') }}</option>
            <option value="window">{{ t('Time window') }}</option>
          </select>
        </label>
        <label class="aa-ps-field">
          <span>{{ t('Camera Behavior') }}</span>
          <select v-model="form.cameraBehavior">
            <option value="center">{{ t('Center on item') }}</option>
            <option value="fly-to">{{ t('Fly to item') }}</option>
            <option value="none">{{ t('Do not move') }}</option>
          </select>
        </label>
        <label class="aa-ps-field">
          <span>{{ t('Accent Color') }}</span>
          <input v-model="form.accentColor" type="color" />
        </label>
      </div>

      <div class="aa-ps-actions">
        <button type="submit" class="aa-btn aa-btn--sm aa-btn--primary" :disabled="busy">
          {{ busy ? t('Saving…') : t('Save & Connect') }}
        </button>
      </div>
    </form>

    <!-- Configured Sources List -->
    <div v-if="store.authenticated && store.sources.length" class="aa-ps-list">
      <div v-for="src in store.sources" :key="src.id" class="aa-ps-card">
        <div class="aa-ps-card__info">
          <strong>{{ src.name }}</strong>
          <span class="aa-badge aa-badge--pack">{{ src.transport.toUpperCase() }}</span>
          <small>{{ src.endpointUrl || src.s3Config?.bucket }}</small>
        </div>
        <div class="aa-ps-card__btns">
          <button
            type="button"
            class="aa-btn aa-btn--sm"
            @click="store.toggleLayer(src.id)"
          >
            {{ store.activeIds.includes(src.id) ? t('Hide Layer') : t('Show Layer') }}
          </button>
          <button type="button" class="aa-btn aa-btn--sm" :disabled="busy" @click="runTest(src)">
            {{ t('Test') }}
          </button>
          <button type="button" class="aa-btn aa-btn--sm" :disabled="busy" @click="removeSource(src)">
            {{ t('Delete') }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.aa-ps-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aa-ps-msg {
  margin: 0;
  font-size: 11px;
  color: var(--aa-text-secondary, #92aab5);
}
.aa-ps-msg.is-ok { color: var(--aa-mint, #a6ead5); }
.aa-ps-msg.is-err { color: #f87171; }
.aa-ps-form {
  display: grid;
  gap: 8px;
  padding: 10px;
  background: var(--aa-surface-inset, #070c11);
  border: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.2));
  border-radius: 2px;
}
.aa-ps-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}
.aa-ps-field {
  display: grid;
  gap: 3px;
  font-size: 10.5px;
  color: var(--aa-text-secondary, #92aab5);
}
.aa-ps-field input,
.aa-ps-field select {
  background: #0b141d;
  color: var(--aa-text-primary, #e2edf0);
  border: 1px solid var(--aa-border-default, #334650);
  border-radius: 2px;
  padding: 5px 7px;
  font-size: 11.5px;
}
.aa-ps-list {
  display: grid;
  gap: 6px;
}
.aa-ps-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px;
  background: var(--aa-surface-inset, #070c11);
  border: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.16));
  border-radius: 2px;
}
.aa-ps-card__info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.aa-ps-card__info small {
  color: var(--aa-text-secondary, #92aab5);
  font-family: var(--aa-font-mono, monospace);
  font-size: 10px;
}
.aa-ps-card__btns {
  display: flex;
  gap: 5px;
}
</style>
