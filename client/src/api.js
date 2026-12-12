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
