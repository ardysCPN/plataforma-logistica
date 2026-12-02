const mockDisconnect = jest.fn();
const mockConnect = jest.fn();
const mockEmit = jest.fn();
const mockOn = jest.fn();

const mockSocketObj: any = {
  connected: true,
  active: true,
  auth: undefined,
  disconnect: mockDisconnect,
  connect: mockConnect,
  emit: mockEmit,
  on: mockOn,
};

jest.mock('socket.io-client', () => ({
  io: jest.fn(() => mockSocketObj),
}));

import { getSocket, connectSocket, disconnectSocket, joinOrderRoom } from '../services/socket';

describe('Socket Service - Autenticación JWT y Reconexión en APK/Web/PWA', () => {
  beforeEach(() => {
    disconnectSocket();
    jest.clearAllMocks();
    mockSocketObj.connected = true;
    mockSocketObj.active = true;
    mockSocketObj.auth = undefined;
  });

  it('debe forzar disconnect + connect cuando llega un JWT nuevo sobre un socket previamente creado sin token', () => {
    // 1. Simular llamada temprana antes del login (sin token)
    const initial = getSocket(null);
    expect(initial).toBe(mockSocketObj);
    expect(mockDisconnect).not.toHaveBeenCalled();

    // 2. Usuario inicia sesión y conecta con JWT real
    connectSocket('jwt_token_conductor_123');

    expect(mockSocketObj.auth).toEqual({ token: 'jwt_token_conductor_123' });
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
    expect(mockConnect).toHaveBeenCalledTimes(1);
  });

  it('debe emitir order:join al unirse a una sala de orden activa', () => {
    connectSocket('jwt_token_cliente_456');
    joinOrderRoom('order-abc-123');
    expect(mockEmit).toHaveBeenCalledWith('order:join', 'order-abc-123');
  });
});
