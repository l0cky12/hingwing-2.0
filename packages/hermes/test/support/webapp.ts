import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { fakeWebapp, type FakeWebapp, type WebappScenarioName } from '../../src/testing/fake-webapp'
import { systemClock, type Clock } from '../../src/wire/link'
import type { Loopback } from '../../src/testing/loopback'
import { closing, errandGateway, listen } from './host'

export const webapp = async (
  name: WebappScenarioName,
  options: { readonly gateway?: Loopback; readonly clock?: Clock; readonly prefix?: string } = {}
): Promise<FakeWebapp> => {
  const { gateway = await listen(errandGateway()), clock = systemClock, ...rest } = options
  const web = closing(await fakeWebapp(name, gateway, clock, rest), held => held.close())
  // This test process trusts the proxy's certificate, as a run of the app does through NODE_EXTRA_CA_CERTS.
  if (web.proxy !== null) setDefaultCACertificates([...getCACertificates('default'), web.proxy.ca])
  return web
}
