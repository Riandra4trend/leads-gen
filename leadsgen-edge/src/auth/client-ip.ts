import { parseIpv6 } from '../lib/fetcher'

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/

export function clientIp(request: Request): string | null {
  const value = request.headers.get('CF-Connecting-IP')?.trim() ?? ''
  return value === '' ? null : value.slice(0, 64)
}

export function ipKey(request: Request): string {
  const ip = clientIp(request)
  if (ip === null) return 'unknown'
  if (IPV4.test(ip)) return ip
  const groups = parseIpv6(ip.replace(/^\[|\]$/g, '').replace(/%.*$/, ''))
  if (groups === null) return ip.toLowerCase()
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`
}
