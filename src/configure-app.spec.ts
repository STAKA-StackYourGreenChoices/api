import { ValidationPipe } from '@nestjs/common';
import { configureApp, isPublicPath } from './configure-app';

describe('configureApp', () => {
  const makeApp = () => ({
    getHttpAdapter: () => ({ set: jest.fn() }),
    useGlobalPipes: jest.fn(),
    enableCors: jest.fn(),
    enableShutdownHooks: jest.fn(),
  });

  afterEach(() => {
    delete process.env.CORS_ORIGINS;
  });

  it('installs a whitelisting validation pipe', () => {
    const app = makeApp();
    configureApp(app as never);
    expect(app.useGlobalPipes).toHaveBeenCalledWith(expect.any(ValidationPipe));
  });

  it('enables shutdown hooks so SIGTERM drains in-flight requests', () => {
    const app = makeApp();
    configureApp(app as never);
    expect(app.enableShutdownHooks).toHaveBeenCalledTimes(1);
  });

  /** The CORS options configureApp picks for a request to `url`. */
  const corsFor = (url: string) => {
    const app = makeApp();
    configureApp(app as never);
    const delegate = app.enableCors.mock.calls[0][0] as (
      req: { url: string },
      cb: (err: unknown, options: unknown) => void,
    ) => void;
    let options: unknown;
    delegate({ url }, (_err, value) => (options = value));
    return options;
  };

  it('parses CORS_ORIGINS into a list and drops empty entries', () => {
    process.env.CORS_ORIGINS = 'https://a.example.com,,https://b.example.com';
    expect(corsFor('/digital-cards/mine')).toEqual({
      origin: ['https://a.example.com', 'https://b.example.com'],
      credentials: true,
      exposedHeaders: ['Retry-After'],
    });
  });

  it('sends an empty origin list when CORS_ORIGINS is unset', () => {
    expect(corsFor('/auth/me')).toMatchObject({ origin: [] });
  });

  it('lets any site read /public/* without credentials', () => {
    process.env.CORS_ORIGINS = 'https://a.example.com';
    expect(corsFor('/public/tags/abc')).toMatchObject({
      origin: '*',
      credentials: false,
    });
  });

  it.each([
    ['/public/tags/x', true],
    ['/public?x=1', true],
    ['/public', true],
    ['/publicity', false],
    ['/products/public', false],
  ])('isPublicPath(%s) is %s', (url, expected) => {
    expect(isPublicPath(url)).toBe(expected);
  });
});
