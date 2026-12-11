import { apiRequest } from './api'

export interface AuthData {
  accessToken: string
  tokenType: string
  id: number
  username: string
  email: string
  fullName: string
  roles: string[]
}

export function getSavedRoles(): string[] {
  try {
    const raw = localStorage.getItem('savedRoles')
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed.map(String)
      }
    }
  } catch {
    // Ignore parse error
  }
  return []
}

export async function login(
  usernameOrEmail: string,
  password: string,
): Promise<AuthData> {
  try {
    const result = await apiRequest<AuthData>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ usernameOrEmail, password }),
    })

    const roles = Array.isArray(result.data.roles) ? result.data.roles : []
    localStorage.setItem('accessToken', result.data.accessToken)
    localStorage.setItem('savedUsername', result.data.fullName || result.data.username)
    localStorage.setItem('savedLoginUsername', result.data.username || '')
    localStorage.setItem('savedRoles', JSON.stringify(roles))

    return result.data
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error('Không thể kết nối tới máy chủ Backend. Vui lòng kiểm tra trạng thái máy chủ.')
    }
    throw err
  }
}

export async function registerUser(user: {
  username: string
  email: string
  password: string
  fullName: string
  role: string
}) {
  const result = await apiRequest('/auth/register', {
    method: 'POST',
    body: JSON.stringify(user),
  })

  return result.data
}

export function logout() {
  localStorage.removeItem('accessToken')
  localStorage.removeItem('savedUsername')
  localStorage.removeItem('savedLoginUsername')
  localStorage.removeItem('savedRoles')
}
