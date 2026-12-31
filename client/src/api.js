const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api'

export const apiUrl = endpoint => `${BASE_URL}${endpoint}`

export const fetchApi = async (endpoint, options = {}) => {
  const url = apiUrl(endpoint)

  const isFormData = options.body instanceof FormData

  const headers = {
    ...(options.headers || {}),
  }

  if (!isFormData) {
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json'
    }
  }

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  })

  if (!response.ok) {
    const ct = response.headers.get('content-type') || ''
    const errorData = ct.includes('application/json')
      ? await response.json().catch(() => ({}))
      : {}
    throw Object.assign(new Error(errorData.message || `API 요청 실패 (${response.status})`), { status: response.status })
  }

  const ct = response.headers.get('content-type') || ''
  if (ct.includes('application/json')) return response.json()
  return response.text()
}

export function uploadFile(endpoint, file, signal, onProgress) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    request.open('PUT', apiUrl(endpoint));
    request.withCredentials = true;
    request.responseType = 'json';
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    const abort = () => request.abort();
    request.upload.onprogress = event => onProgress(event.loaded);
    request.onload = () => {
      if (request.status === 201) resolve(request.response);
      else reject(new Error(request.response?.message || '업로드 실패 (' + request.status + ')'));
    };
    request.onerror = () => reject(new Error('업로드 중 연결이 끊어졌습니다.'));
    request.onabort = () => reject(signal.reason);
    request.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    request.send(file);
  });
}
