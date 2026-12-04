import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, ScrollView, Alert, Platform, Linking, ActivityIndicator, TextInput, AppState } from 'react-native';
import { useRouter } from 'expo-router';
import { UniversalMap } from '../../components/map/UniversalMap';
import { Button } from '../../components/common/Button';
import { Input } from '../../components/common/Input';
import { UniversalBottomSheet } from '../../components/common/UniversalBottomSheet';
import { PinModal } from '../../components/common/PinModal';
import { ChatModal } from '../../components/chat/ChatModal';
import { ChatsModal } from '../../components/chat/ChatsModal';
import { HistoryModal } from '../../components/common/HistoryModal';
import { PqrModal } from '../../components/common/PqrModal';
import { AppDrawer } from '../../components/common/AppDrawer';
import { ProfileModal } from '../../components/common/ProfileModal';
import { NotificationBanner, BannerNotification } from '../../components/common/NotificationBanner';
import { UpdatePromptModal } from '../../components/common/UpdatePromptModal';
import { DailyEarningsModal } from '../../components/courier/DailyEarningsModal';
import { RatingsModal } from '../../components/courier/RatingsModal';
import { useAuthStore } from '../../stores/authStore';
import { api } from '../../services/api';
import { getSocket, joinOrderRoom, onSocketConnect } from '../../services/socket';
import { locationTracker, setActiveOrdersForTracker, markOrderIdsAsSeen } from '../../services/locationTracker';
import { haversineDistanceMeters } from '../../services/routeDeviationService';
import { notificationService } from '../../services/notificationService';
import { appStorage } from '../../services/storage';
import { DEFAULT_CITY_CENTER } from '../../services/geocodingService';
import { versionService, VersionCheckResult } from '../../services/versionService';
import { formatServiceType, formatOrderStatus, getServiceIcon } from '../../utils/formatters';
import {
  ServiceOrder,
  SOCKET_EVENTS,
  SocketOrderNewAvailablePayload,
  SocketCorridorAlertPayload,
  SocketOrderAssignedPayload,
  SocketBidCounterClientPayload,
} from '@plataforma/shared';

interface CourierSubmittedBidState {
  bidId: string;
  amount: number;
  lastOfferedBy: 'COURIER' | 'CLIENT';
  clientName?: string;
}

export default function CourierHomeScreen() {
  const router = useRouter();
  const { user, logout } = useAuthStore();

  const [availableOrders, setAvailableOrders] = useState<SocketOrderNewAvailablePayload[]>([]);
  const [corridorAlerts, setCorridorAlerts] = useState<SocketCorridorAlertPayload[]>([]);
  const [activeOrders, setActiveOrders] = useState<ServiceOrder[]>([]);
  const [courierLocation, setCourierLocation] = useState<{ latitude: number; longitude: number; bearing?: number } | null>(() =>
    locationTracker.getCachedLocation()
  );
  const [courierTrail, setCourierTrail] = useState<[number, number][]>([]);
  const activeOrdersCountRef = useRef<number>(0);
  const [bgGpsGranted, setBgGpsGranted] = useState<boolean>(true);
  const [isAvailable, setIsAvailable] = useState<boolean>(() => appStorage.getItem('courier_is_online') !== 'false');
  const [togglingAvailability, setTogglingAvailability] = useState<boolean>(false);
  const [submittedBids, setSubmittedBids] = useState<Record<string, CourierSubmittedBidState>>({});
  const [locatingGps, setLocatingGps] = useState(false);
  const [previewOrder, setPreviewOrder] = useState<SocketOrderNewAvailablePayload | null>(null);
  const lastChatMsgIdRef = useRef<string | null>(null);
  const chatModalVisibleRef = useRef(false);
  const selectedOrderIdForChatRef = useRef<string | null>(null);
  const isAvailableRef = useRef<boolean>(isAvailable);

  useEffect(() => {
    isAvailableRef.current = isAvailable;
  }, [isAvailable]);

  // Modo Oscuro (Feature 7)
  const [darkMode, setDarkMode] = useState(false);

  // Modo Destino para el Conductor (Feature 4)
  const [targetDestination, setTargetDestination] = useState<string | null>(null);
  const [destModalVisible, setDestModalVisible] = useState(false);
  const [destCustomInput, setDestCustomInput] = useState('');
  const [onlyShowMatchingDest, setOnlyShowMatchingDest] = useState(false);

  // Modales y Notificaciones
  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [selectedOrderIdForPin, setSelectedOrderIdForPin] = useState<string | null>(null);
  const [chatModalVisible, setChatModalVisible] = useState(false);
  const [chatsModalVisible, setChatsModalVisible] = useState(false);
  const [selectedOrderIdForChat, setSelectedOrderIdForChat] = useState<string | null>(null);
  const [historyVisible, setHistoryVisible] = useState(false);
  const [pqrModalVisible, setPqrModalVisible] = useState(false);
  const [selectedPqrOrderId, setSelectedPqrOrderId] = useState<string>('');
  const [profileModalVisible, setProfileModalVisible] = useState(false);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [activeNotification, setActiveNotification] = useState<BannerNotification | null>(null);
  const [unreadChatsCount, setUnreadChatsCount] = useState(0);
  const [versionInfo, setVersionInfo] = useState<VersionCheckResult | null>(null);
  const [updatePromptVisible, setUpdatePromptVisible] = useState(false);
  const [earningsModalVisible, setEarningsModalVisible] = useState(false);
  const [ratingsModalVisible, setRatingsModalVisible] = useState(false);
  const [loadingAction, setLoadingAction] = useState(false);
  const [counterOfferOrderId, setCounterOfferOrderId] = useState<string | null>(null);
  const [customCounterOffer, setCustomCounterOffer] = useState<string>('');
  const [isRadarCollapsed, setIsRadarCollapsed] = useState<boolean>(false);

  const MAX_NEGATIVE_BALANCE = -4000;

  const hasSufficientBalanceFor = (offerPrice: number): boolean => {
    const currentBal = Number(user?.walletBalance ?? 0);
    const estCommission = Math.round(Number(offerPrice || 0) * 0.1);
    return currentBal >= MAX_NEGATIVE_BALANCE && currentBal - estCommission >= MAX_NEGATIVE_BALANCE;
  };

  const ensureBalanceOrAlert = (offerPrice: number): boolean => {
    if (hasSufficientBalanceFor(offerPrice)) return true;
    const currentBal = Number(user?.walletBalance ?? 0);
    const estCommission = Math.round(Number(offerPrice || 0) * 0.1);
    const msg =
      `No tienes saldo suficiente en tu billetera ($${currentBal.toLocaleString('es-CO')} COP).\n\n` +
      `Puedes tener hasta -$4.000 COP de saldo negativo y la comisión estimada de esta oferta ($${estCommission.toLocaleString('es-CO')} COP) supera ese límite.\n\nRecarga tu billetera para tomar esta oferta.`;

    if (Platform.OS === 'web') {
      if (window.confirm(`${msg}\n\n¿Ir a recargar tu billetera ahora?`)) {
        router.push('/(courier)/wallet');
      }
    } else {
      Alert.alert('Saldo insuficiente', msg, [
        { text: 'Cancelar', style: 'cancel' },
        { text: '💰 Recargar Billetera', onPress: () => router.push('/(courier)/wallet') },
      ]);
    }
    return false;
  };

  const refreshUnreadChatsCount = () => {
    api
      .get<Array<{ unreadCount?: number }>>('/api/chat/my-chats')
      .then((res) => {
        if (Array.isArray(res.data)) {
          const total = res.data.reduce((sum, c) => sum + Number(c.unreadCount || 0), 0);
          setUnreadChatsCount(total);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    chatModalVisibleRef.current = chatModalVisible;
    selectedOrderIdForChatRef.current = selectedOrderIdForChat;
  }, [chatModalVisible, selectedOrderIdForChat]);

  // Suscripción en vivo a posición y rumbo GPS (mantiene el mapa 3D sincronizado con la dirección real)
  useEffect(() => {
    const unsubscribe = locationTracker.subscribeLocation((liveLoc) => {
      setCourierLocation({
        latitude: liveLoc.latitude,
        longitude: liveLoc.longitude,
        bearing: liveLoc.bearing,
      });
      if (activeOrdersCountRef.current > 0) {
        setCourierTrail((prev) => {
          if (prev.length === 0) return [[liveLoc.longitude, liveLoc.latitude]];
          const last = prev[prev.length - 1];
          const moved = haversineDistanceMeters(last[1], last[0], liveLoc.latitude, liveLoc.longitude);
          if (moved < 8) return prev;
          return [...prev, [liveLoc.longitude, liveLoc.latitude] as [number, number]].slice(-250);
        });
      }
    });
    return unsubscribe;
  }, []);

  // Capturar GPS explícitamente (y asegurar permiso en segundo plano)
  const handleCaptureGps = async () => {
    setLocatingGps(true);
    try {
      const granted = await locationTracker.requestPermissions(true);
      if (granted) {
        const bgGranted = await locationTracker.hasBackgroundPermission();
        setBgGpsGranted(bgGranted);
        const loc = await locationTracker.getCurrentLocation();
        if (loc) {
          setCourierLocation(loc);
          locationTracker.startTracking(activeOrders.map((o) => o.id));
        }
      } else {
        const msg = 'Por favor habilita el permiso de ubicación en tu navegador o celular para poder trabajar.';
        if (Platform.OS === 'web') alert(msg);
        else Alert.alert('Ubicación requerida', msg);
      }
    } catch (err) {
      console.warn('Error al capturar GPS:', err);
    } finally {
      setLocatingGps(false);
    }
  };

  // Cambiar disponibilidad en tiempo real (solo los conductores disponibles reciben ofertas)
  const handleToggleAvailability = async () => {
    if (togglingAvailability) return;
    const nextOnline = !isAvailable;
    setTogglingAvailability(true);
    try {
      await api.patch('/api/orders/courier/availability', { isOnline: nextOnline });
      setIsAvailable(nextOnline);
      isAvailableRef.current = nextOnline;
      appStorage.setItem('courier_is_online', nextOnline ? 'true' : 'false');

      const socket = getSocket();
      if (socket.connected) {
        socket.emit(SOCKET_EVENTS.COURIER_AVAILABILITY, { isOnline: nextOnline });
      }

      if (nextOnline) {
        locationTracker.startTracking(activeOrders.map((o) => o.id));
        const res = await api.get<SocketOrderNewAvailablePayload[]>('/api/orders/available');
        if (Array.isArray(res.data)) {
          setAvailableOrders(res.data);
          markOrderIdsAsSeen(res.data.map((o) => o.orderId));
        }
        setActiveNotification({
          id: 'availability_status',
          updatedAt: Date.now(),
          type: 'STATUS',
          title: '🟢 ¡Estás Disponible!',
          message: 'Ahora recibirás ofertas y alertas de servicios en tiempo real.',
        });
      } else {
        if (activeOrders.length === 0) {
          locationTracker.stopTracking(true).catch(() => {});
        }
        setActiveNotification({
          id: 'availability_status',
          updatedAt: Date.now(),
          type: 'INFO',
          title: '⚫ Modo No Disponible',
          message: 'Dejarás de recibir nuevas ofertas hasta que vuelvas a activarte.',
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo cambiar tu disponibilidad';
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Error', msg);
    } finally {
      setTogglingAvailability(false);
    }
  };

  // Verificación de actualización disponible (se ejecuta únicamente 1 vez por sesión)
  useEffect(() => {
    if (versionService.isDismissedForSession()) return;
    versionService
      .checkVersion()
      .then((res) => {
        if (res && res.isOutdated && (!versionService.isDismissedForSession() || res.isMandatory)) {
          setVersionInfo(res);
          setUpdatePromptVisible(true);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let isMounted = true;

    // Intentar obtener GPS inicial con caché
    const cached = locationTracker.getCachedLocation();
    if (cached && !courierLocation) {
      setCourierLocation(cached);
    }

    locationTracker.requestPermissions(true).then(async (granted) => {
      if (granted && isMounted) {
        const bgGranted = await locationTracker.hasBackgroundPermission();
        if (isMounted) setBgGpsGranted(bgGranted);
        const loc = await locationTracker.getCurrentLocation();
        if (loc && isMounted) {
          setCourierLocation({ latitude: loc.latitude, longitude: loc.longitude, bearing: loc.bearing });
        }
        locationTracker.startTracking(activeOrders.map((o) => o.id));
      }
    });

    const syncCourierState = async () => {
      try {
        const availRes = await api.get<{ isOnline: boolean }>('/api/orders/courier/availability');
        if (isMounted && typeof availRes.data?.isOnline === 'boolean') {
          setIsAvailable(availRes.data.isOnline);
          isAvailableRef.current = availRes.data.isOnline;
          appStorage.setItem('courier_is_online', availRes.data.isOnline ? 'true' : 'false');
        }
      } catch {
        // Usar estado en memoria si falla consulta de disponibilidad
      }

      try {
        const res = await api.get<SocketOrderNewAvailablePayload[]>('/api/orders/available');
        if (isMounted && Array.isArray(res.data)) {
          // Deduplicar por orderId como defensa adicional
          const deduped = Array.from(new Map(res.data.map((o) => [o.orderId, o])).values());
          setAvailableOrders(deduped);
          markOrderIdsAsSeen(deduped.map((o) => o.orderId));
          // Hidratar ofertas previas enviadas por el conductor y contraofertas del cliente
          const restoredBids: Record<string, CourierSubmittedBidState> = {};
          deduped.forEach((o) => {
            if (o.myBid) {
              restoredBids[o.orderId] = {
                bidId: o.myBid.bidId,
                amount: o.myBid.bidAmount,
                lastOfferedBy: o.myBid.lastOfferedBy || 'COURIER',
              };
            }
          });
          setSubmittedBids((prev) => ({ ...prev, ...restoredBids }));
        }
      } catch (err) {
        console.warn('Error cargando órdenes disponibles:', err);
      }

      refreshUnreadChatsCount();

      try {
        const activeRes = await api.get<ServiceOrder[]>('/api/orders/my-active');
        if (isMounted && Array.isArray(activeRes.data)) {
          setActiveOrders(activeRes.data);
          if (activeRes.data.length > 0) {
            activeRes.data.forEach((o) => joinOrderRoom(o.id));
            locationTracker.startTracking(activeRes.data.map((o) => o.id));
          }
        }
      } catch (err) {
        console.warn('No hay órdenes activas asignadas:', err);
      }
    };

    syncCourierState();

    const socket = getSocket();

    // Resincronizar inmediatamente al reconectar socket o al volver a primer plano
    const unsubReconnect = onSocketConnect(() => {
      syncCourierState();
    });

    const appStateSub =
      Platform.OS !== 'web'
        ? AppState.addEventListener('change', (state) => {
            if (state === 'active') {
              syncCourierState();
            }
          })
        : null;

    // Sondeo de respaldo ligero cada 12s solo mientras el socket no esté conectado (garantiza sincronización APK/PWA)
    const syncFallbackInterval = setInterval(() => {
      if (isAvailableRef.current && !getSocket().connected) {
        syncCourierState();
      }
    }, 12000);

    const handleAvailabilityUpdated = (data: { isOnline: boolean }) => {
      setIsAvailable(Boolean(data?.isOnline));
      isAvailableRef.current = Boolean(data?.isOnline);
      appStorage.setItem('courier_is_online', data?.isOnline ? 'true' : 'false');
    };

    const handleNewOrder = (order: SocketOrderNewAvailablePayload) => {
      if (!isAvailableRef.current) return;
      markOrderIdsAsSeen([order.orderId]);
      setAvailableOrders((prev) => {
        const next = [order, ...prev.filter((o) => o.orderId !== order.orderId)];
        const count = next.length;
        const formattedPrice = Number(order.offeredPrice || 0).toLocaleString('es-CO');
        const bodyText = `${formatServiceType(order.serviceType)}: ${order.originAddress || 'Recogida'} → ${order.destinationAddress || 'Entrega'} • $${formattedPrice} COP`;

        // Agrupar notificaciones bajo un solo ID estable (sin parpadeo ni avalancha de alertas)
        setActiveNotification({
          id: 'courier_new_orders',
          updatedAt: Date.now(),
          type: 'STATUS',
          title: count > 1 ? `🔔 ${count} servicios disponibles cerca` : '🔔 ¡Nuevo Servicio Solicitado!',
          message: bodyText,
        });

        notificationService.showSystemNotification({
          title: '🔔 ¡Nuevo Servicio Solicitado!',
          groupedTitle: (c) => `🔔 ${c} nuevos servicios disponibles`,
          body: bodyText,
          sound: true,
          groupKey: 'domy_new_orders',
          data: { orderId: order.orderId, type: 'NEW_ORDER' },
        });

        return next;
      });
    };

    const handleClientCounterBid = (payload: SocketBidCounterClientPayload) => {
      if (payload.courierId !== user?.id) return;
      setSubmittedBids((prev) => ({
        ...prev,
        [payload.orderId]: {
          bidId: payload.bidId,
          amount: Number(payload.counterAmount),
          lastOfferedBy: 'CLIENT',
          clientName: payload.clientName,
        },
      }));
      const formatted = Number(payload.counterAmount || 0).toLocaleString('es-CO');
      setActiveNotification({
        id: `counter_${payload.orderId}`,
        updatedAt: Date.now(),
        type: 'BID',
        title: '💬 ¡Contraoferta del Cliente!',
        message: `${payload.clientName || 'El cliente'} propone $${formatted} COP. ¡Acepta o modifica tu tarifa!`,
      });
      notificationService.showSystemNotification({
        title: '💬 ¡Contraoferta del Cliente!',
        body: `${payload.clientName || 'El cliente'} propone $${formatted} COP. ¡Acepta o contraoferta!`,
        sound: true,
        groupKey: `counter_${payload.orderId}`,
        data: { orderId: payload.orderId, bidId: payload.bidId, type: 'BID_COUNTER_CLIENT' },
      });
    };

    const handleCorridorAlert = (alert: SocketCorridorAlertPayload) => {
      setCorridorAlerts((prev) => [alert, ...prev.filter((a) => a.orderId !== alert.orderId)]);
    };

    const handleOrderCancelled = (data: { orderId: string; reason?: string }) => {
      setAvailableOrders((prev) => prev.filter((o) => o.orderId !== data.orderId));
      setActiveOrders((prev) => prev.filter((o) => o.id !== data.orderId));
      setSubmittedBids((prev) => {
        const next = { ...prev };
        delete next[data.orderId];
        return next;
      });
      setPreviewOrder((current) => {
        if (current && current.orderId === data.orderId) {
          setActiveNotification({
            id: `cancelled_${data.orderId}`,
            type: 'INFO',
            title: 'Solicitud Cancelada',
            message: data.reason || 'El cliente ha cancelado la solicitud.',
          });
          return null;
        }
        return current;
      });
    };

    const handleOrderTaken = (data: { orderId: string; courierId?: string; message?: string }) => {
      if (data.courierId !== user?.id) {
        setAvailableOrders((prev) => prev.filter((o) => o.orderId !== data.orderId));
        setSubmittedBids((prev) => {
          const next = { ...prev };
          delete next[data.orderId];
          return next;
        });
        setPreviewOrder((current) => {
          if (current && current.orderId === data.orderId) {
            setActiveNotification({
              id: `taken_${data.orderId}`,
              type: 'INFO',
              title: 'Pedido Asignado',
              message: 'El pedido fue tomado por otro conductor.',
            });
            return null;
          }
          return current;
        });
      }
    };

    // Al asignarse la orden al conductor
    const handleOrderAssigned = async (payload: SocketOrderAssignedPayload) => {
      if (payload.courier?.id === user?.id) {
        setPreviewOrder(null);
        try {
          const res = await api.get<ServiceOrder>(`/api/orders/${payload.orderId}`);
          if (isMounted) {
            setActiveOrders((prev) => [res.data, ...prev.filter((o) => o.id !== payload.orderId)]);
            setAvailableOrders((prev) => prev.filter((o) => o.orderId !== payload.orderId));
            setSubmittedBids((prev) => {
              const next = { ...prev };
              delete next[payload.orderId];
              return next;
            });
            // 1. Unirse a la sala socket de la orden
            joinOrderRoom(payload.orderId);
            // 2. Iniciar rastreo de ubicación de inmediato y emitir posición actual
            locationTracker.startTracking([payload.orderId]);
            locationTracker.emitCurrentLocationNow().catch(() => {});
            // 3. Emitir notificación agrupada (primer plano: banner limpio; segundo plano: nativa del SO)
            setActiveNotification({
              id: `assigned_${payload.orderId}`,
              updatedAt: Date.now(),
              type: 'STATUS',
              title: '🎉 ¡Pedido Adjudicado!',
              message: 'El cliente ha aceptado tu tarifa. Dirígete al punto de recogida.',
            });
            notificationService.showSystemNotification({
              title: '🎉 ¡Pedido Adjudicado!',
              body: 'El cliente ha aceptado tu tarifa. Dirígete al punto de recogida.',
              sound: true,
              groupKey: `assigned_${payload.orderId}`,
              data: { orderId: payload.orderId, type: 'ORDER_ASSIGNED' },
            });
          }
        } catch {
          // Fallback
        }
      }
    };

    const handleChatReceive = (msg: any) => {
      if (msg.senderId !== user?.id) {
        if (msg.id && lastChatMsgIdRef.current === msg.id) return;
        lastChatMsgIdRef.current = msg.id || null;

        const isViewingThisChat =
          chatModalVisibleRef.current && selectedOrderIdForChatRef.current === msg.orderId;

        if (!isViewingThisChat) {
          setUnreadChatsCount((prev) => prev + 1);
          setActiveNotification({
            id: `chat_${msg.orderId}`,
            updatedAt: Date.now(),
            type: 'CHAT',
            title: `💬 Mensaje de ${msg.senderName || 'Cliente'}`,
            message: msg.content,
            onPress: () => {
              setSelectedOrderIdForChat(msg.orderId);
              setChatModalVisible(true);
            },
          });
          notificationService.showSystemNotification({
            title: `💬 Mensaje de ${msg.senderName || 'Cliente'}`,
            groupedTitle: (c) => `💬 ${c} mensajes nuevos de ${msg.senderName || 'Cliente'}`,
            body: msg.content,
            sound: true,
            channelType: 'MESSAGES',
            soundType: 'MESSAGE',
            groupKey: `chat_${msg.orderId}`,
            data: { orderId: msg.orderId, type: 'CHAT' },
          });
        }
      }
    };

    socket.on(SOCKET_EVENTS.COURIER_AVAILABILITY_UPDATED, handleAvailabilityUpdated);
    socket.on(SOCKET_EVENTS.ORDER_NEW_AVAILABLE, handleNewOrder);
    socket.on(SOCKET_EVENTS.BID_COUNTER_CLIENT, handleClientCounterBid);
    socket.on(SOCKET_EVENTS.ORDER_CORRIDOR_ALERT, handleCorridorAlert);
    socket.on(SOCKET_EVENTS.ORDER_CANCELLED, handleOrderCancelled);
    socket.on(SOCKET_EVENTS.ORDER_TAKEN, handleOrderTaken);
    socket.on(SOCKET_EVENTS.ORDER_ASSIGNED, handleOrderAssigned);
    socket.on(SOCKET_EVENTS.CHAT_RECEIVE, handleChatReceive);

    return () => {
      isMounted = false;
      unsubReconnect();
      appStateSub?.remove();
      clearInterval(syncFallbackInterval);
      socket.off(SOCKET_EVENTS.COURIER_AVAILABILITY_UPDATED, handleAvailabilityUpdated);
      socket.off(SOCKET_EVENTS.ORDER_NEW_AVAILABLE, handleNewOrder);
      socket.off(SOCKET_EVENTS.BID_COUNTER_CLIENT, handleClientCounterBid);
      socket.off(SOCKET_EVENTS.ORDER_CORRIDOR_ALERT, handleCorridorAlert);
      socket.off(SOCKET_EVENTS.ORDER_CANCELLED, handleOrderCancelled);
      socket.off(SOCKET_EVENTS.ORDER_TAKEN, handleOrderTaken);
      socket.off(SOCKET_EVENTS.ORDER_ASSIGNED, handleOrderAssigned);
      socket.off(SOCKET_EVENTS.CHAT_RECEIVE, handleChatReceive);
    };
  }, [user?.id]);

  // Sincronizar órdenes activas con el rastreador de GPS en segundo plano sin reiniciar el Foreground Service
  useEffect(() => {
    activeOrdersCountRef.current = activeOrders.length;
    setActiveOrdersForTracker(activeOrders.map((o) => o.id));
    if (activeOrders.length === 0) {
      setCourierTrail([]);
    }
  }, [activeOrders]);

  // Tomar mandado atómicamente
  const handleClaimErrand = async (orderId: string, offeredPrice?: number) => {
    if (typeof offeredPrice === 'number' && !ensureBalanceOrAlert(offeredPrice)) return;
    setLoadingAction(true);
    try {
      const res = await api.post(`/api/bids/claim-errand/${orderId}`);
      if (Platform.OS === 'web') alert(res.data.message);
      else Alert.alert('¡Éxito!', res.data.message);

      setAvailableOrders((prev) => prev.filter((o) => o.orderId !== orderId));
      const orderRes = await api.get<ServiceOrder>(`/api/orders/${orderId}`);
      setActiveOrders((prev) => [orderRes.data, ...prev]);
      joinOrderRoom(orderRes.data.id);
      locationTracker.startTracking([orderRes.data.id]);
      locationTracker.emitCurrentLocationNow().catch(() => {});
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo adjudicar el mandado';
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Aviso', msg);
    } finally {
      setLoadingAction(false);
    }
  };

  // Enviar oferta, contraoferta o MODIFICAR una oferta ya enviada
  const handleSubmitBid = async (orderId: string, offeredPrice: number) => {
    if (!ensureBalanceOrAlert(offeredPrice)) return;
    setLoadingAction(true);
    try {
      const res = await api.post('/api/bids', {
        orderId,
        bidAmount: offeredPrice,
        etaMinutes: 10,
      });
      const bidId = res.data?.id || submittedBids[orderId]?.bidId || `bid_${orderId}`;
      const isUpdate = Boolean(res.data?.isUpdate || submittedBids[orderId]);

      setSubmittedBids((prev) => ({
        ...prev,
        [orderId]: {
          bidId,
          amount: offeredPrice,
          lastOfferedBy: 'COURIER',
        },
      }));
      setActiveNotification({
        id: `bid_sent_${orderId}`,
        updatedAt: Date.now(),
        type: 'STATUS',
        title: isUpdate ? '🔄 ¡Oferta Modificada!' : '⏳ ¡Oferta Enviada!',
        message: `El cliente recibió en tiempo real tu tarifa de $${offeredPrice.toLocaleString('es-CO')} COP.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo enviar la oferta';
      if (Platform.OS === 'web') alert(`Error: ${msg}`);
      else Alert.alert('Error', msg);
    } finally {
      setLoadingAction(false);
    }
  };

  // Aceptar directamente una contraoferta enviada por el cliente
  const handleAcceptClientCounter = async (orderId: string, bidId: string, counterAmount?: number) => {
    if (typeof counterAmount === 'number' && !ensureBalanceOrAlert(counterAmount)) return;
    setLoadingAction(true);
    try {
      await api.post('/api/bids/accept-counter', { orderId, bidId });
      setCounterOfferOrderId(null);
      setAvailableOrders((prev) => prev.filter((o) => o.orderId !== orderId));
      setSubmittedBids((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
      const orderRes = await api.get<ServiceOrder>(`/api/orders/${orderId}`);
      if (orderRes.data) {
        setActiveOrders((prev) => [orderRes.data, ...prev.filter((o) => o.id !== orderId)]);
        joinOrderRoom(orderRes.data.id);
        locationTracker.startTracking([orderRes.data.id]);
        locationTracker.emitCurrentLocationNow().catch(() => {});
      }
      setActiveNotification({
        id: `assigned_${orderId}`,
        updatedAt: Date.now(),
        type: 'STATUS',
        title: '🎉 ¡Contraoferta Aceptada!',
        message: 'El servicio quedó asignado. Dirígete al punto de recogida.',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo aceptar la contraoferta';
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Aviso', msg);
    } finally {
      setLoadingAction(false);
    }
  };

  // Actualizar estado de orden
  const handleUpdateStatus = async (orderId: string, nextStatus: any) => {
    try {
      await api.patch(`/api/orders/${orderId}/status`, { status: nextStatus });
      setActiveOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, status: nextStatus } : o))
      );
      locationTracker.emitCurrentLocationNow().catch(() => {});
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error actualizando estado';
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Error', msg);
    }
  };

  // Verificar PIN OTP para finalizar
  const handleVerifyPin = async (pin: string) => {
    if (!selectedOrderIdForPin) return;
    try {
      const res = await api.post('/api/orders/complete-pin', {
        orderId: selectedOrderIdForPin,
        pin,
      });
      setActiveNotification({
        id: `pin_success_${Date.now()}`,
        type: 'STATUS',
        title: '🏁 ¡Entrega Exitosa!',
        message: `Servicio completado. Comisión debitada: $${Number(res.data.commissionDeducted || 0).toLocaleString()} COP`,
      });

      setActiveOrders((prev) => prev.filter((o) => o.id !== selectedOrderIdForPin));
      setPreviewOrder(null);
      setPinModalVisible(false);
      setSelectedOrderIdForPin(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'PIN inválido';
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Error', msg);
    }
  };

  // Modo Destino: coincidencia de sector o dirección
  const checkDestMatch = (orderDest: string, target: string | null): boolean => {
    if (!target) return false;
    const cleanOrder = orderDest.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const cleanTarget = target.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (cleanOrder.includes(cleanTarget) || cleanTarget.includes(cleanOrder)) return true;
    const words = cleanTarget.split(/[\s,.-]+/).filter((w) => w.length >= 4);
    return words.some((w) => cleanOrder.includes(w));
  };

  const processedOrders = availableOrders
    .filter((order) => {
      if (targetDestination && onlyShowMatchingDest) {
        return checkDestMatch(order.destinationAddress, targetDestination);
      }
      return true;
    })
    .sort((a, b) => {
      // Si el conductor tocó un pin en el mapa, mostrar esa oferta primero
      if (previewOrder?.orderId) {
        if (a.orderId === previewOrder.orderId) return -1;
        if (b.orderId === previewOrder.orderId) return 1;
      }
      if (targetDestination) {
        const aMatch = checkDestMatch(a.destinationAddress, targetDestination) ? 1 : 0;
        const bMatch = checkDestMatch(b.destinationAddress, targetDestination) ? 1 : 0;
        return bMatch - aMatch;
      }
      return 0;
    });

  // Determinar ruta dinámica según fase activa (recalcula desde el GPS vivo en recogida y entrega)
  const currentActive = activeOrders[0];
  const isHeadingToPickup = Boolean(
    currentActive && ['ACCEPTED', 'ARRIVED_AT_ORIGIN', 'PURCHASING'].includes(currentActive.status)
  );
  const mapOrigin = currentActive?.originPoint || previewOrder?.originPoint;
  const mapLiveRouteOrigin = currentActive && courierLocation ? courierLocation : null;
  const mapDestination = isHeadingToPickup
    ? currentActive?.originPoint
    : currentActive?.destinationPoint || previewOrder?.destinationPoint;

  return (
    <View className={`flex-1 ${darkMode ? 'bg-slate-950' : 'bg-slate-50'}`}>
      {/* Notificación Superior Push-Like */}
      <NotificationBanner
        notification={activeNotification}
        onDismiss={() => setActiveNotification(null)}
      />

      {/* Barra Superior Móvil Limpia (sin saldo ni cuadre — disponibles en Menú y Perfil) */}
      <View className="bg-secondary px-4 py-3 pt-12 shadow-md z-20">
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-2.5 flex-1 min-w-0">
            {/* Botón Hamburguesa ☰ con alerta de no leídos */}
            <TouchableOpacity
              onPress={() => setDrawerVisible(true)}
              className="w-10 h-10 rounded-2xl bg-white/10 border border-white/20 items-center justify-center active:bg-white/20 relative"
            >
              <Text className="text-white text-lg font-bold">☰</Text>
              {unreadChatsCount > 0 && (
                <View className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-primary border border-secondary items-center justify-center">
                  <Text className="text-[9px] text-white font-black">{unreadChatsCount}</Text>
                </View>
              )}
            </TouchableOpacity>

            <View className="flex-1 min-w-0">
              <View className="flex-row items-center gap-1.5">
                <Text className="text-white font-black text-base tracking-tight" numberOfLines={1}>
                  ⚡ DOMY
                </Text>
                <View
                  className="w-4 h-4 rounded-full bg-primary items-center justify-center"
                  style={{ backgroundColor: '#FF6B00' }}
                >
                  <Text className="text-white text-[9px] font-black">✓</Text>
                </View>
              </View>
              <View className="flex-row items-center gap-2 mt-0.5 flex-wrap">
                <TouchableOpacity
                  onPress={handleToggleAvailability}
                  disabled={togglingAvailability}
                  className={`flex-row items-center gap-1.5 px-2.5 py-0.5 rounded-full border ${
                    isAvailable
                      ? 'bg-emerald-500/25 border-emerald-400/60'
                      : 'bg-slate-700/80 border-slate-500'
                  }`}
                >
                  <View
                    className={`w-2 h-2 rounded-full ${
                      isAvailable ? 'bg-emerald-400' : 'bg-rose-400'
                    }`}
                  />
                  <Text
                    className={`text-[11px] font-extrabold ${
                      isAvailable ? 'text-emerald-200' : 'text-slate-300'
                    }`}
                  >
                    {togglingAvailability
                      ? '...'
                      : isAvailable
                      ? 'Disponible'
                      : 'No disponible'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={() => setRatingsModalVisible(true)}
                  className="active:opacity-75"
                >
                  <Text className="text-[11px] text-amber-300 font-bold">
                    ⭐ {Number(user?.ratingAvg || 5.0).toFixed(1)}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>

          <TouchableOpacity
            onPress={handleCaptureGps}
            disabled={locatingGps}
            className="bg-emerald-600 active:bg-emerald-700 px-3 py-2 rounded-full flex-row items-center gap-1.5 shadow-sm"
          >
            {locatingGps ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text className="text-xs font-bold text-white">📍 GPS</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>

      {/* Franja de Modo Destino Activo (Feature 4) */}
      {targetDestination && (
        <View className="bg-emerald-700 px-4 py-2.5 flex-row items-center justify-between border-b border-emerald-600 shadow-sm">
          <View className="flex-1 mr-2 flex-row items-center gap-2">
            <Text className="text-white text-base">🎯</Text>
            <View className="flex-1">
              <Text className="text-white font-extrabold text-[11px] uppercase tracking-wider">
                Modo Destino Activo
              </Text>
              <Text className="text-emerald-100 text-xs font-medium" numberOfLines={1}>
                Priorizando pedidos hacia: <Text className="font-bold text-white">{targetDestination}</Text>
              </Text>
            </View>
          </View>
          <View className="flex-row items-center gap-2">
            <TouchableOpacity
              onPress={() => setOnlyShowMatchingDest(!onlyShowMatchingDest)}
              className={`px-2.5 py-1 rounded-full border ${
                onlyShowMatchingDest ? 'bg-white' : 'bg-emerald-800/80 border-emerald-400'
              }`}
            >
              <Text className={`text-[11px] font-bold ${onlyShowMatchingDest ? 'text-emerald-800' : 'text-white'}`}>
                {onlyShowMatchingDest ? '✓ Solo Destino' : 'Ver Todos'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                setTargetDestination(null);
                setOnlyShowMatchingDest(false);
              }}
              className="bg-black/30 px-2.5 py-1 rounded-full"
            >
              <Text className="text-white text-[11px] font-bold">✕ Quitar</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Alerta Destacada de Pedido en Corredor (Batching) */}
      {corridorAlerts.length > 0 && (
        <View className="bg-cyan-500 p-3.5 flex-row items-center justify-between shadow-sm">
          <View className="flex-1 mr-2">
            <Text className="text-white text-xs font-black uppercase tracking-wider">
              ¡Pedido en tu ruta activa!
            </Text>
            <Text className="text-white text-xs">
              +{corridorAlerts[0].extraEarnings} COP • Desvío menor a 400m
            </Text>
          </View>
          <Button
            title="Sumar Pedido"
            variant="secondary"
            onPress={() => handleClaimErrand(corridorAlerts[0].orderId)}
            className="py-1 px-3"
          />
        </View>
      )}

      {/* Aviso discreto para activar GPS "Permitir todo el tiempo" si el conductor solo dio primer plano */}
      {Platform.OS !== 'web' && !bgGpsGranted && (
        <TouchableOpacity
          onPress={() => {
            Alert.alert(
              'GPS en Segundo Plano',
              'Para seguir recibiendo pedidos y transmitiendo tu ruta con la pantalla apagada, selecciona "Permitir todo el tiempo" en Ubicación.',
              [
                { text: 'Ahora no', style: 'cancel' },
                { text: 'Abrir Ajustes', onPress: () => Linking.openSettings().catch(() => {}) },
              ]
            );
          }}
          className="bg-amber-500/95 px-4 py-2 flex-row items-center justify-between"
        >
          <Text className="text-slate-950 text-[11px] font-extrabold flex-1 mr-2">
            📍 Activa ubicación "Todo el tiempo" para trabajar con pantalla bloqueada
          </Text>
          <Text className="text-slate-950 text-[11px] font-black underline">Activar</Text>
        </TouchableOpacity>
      )}

      {/* Mapa del Domiciliario con Cortina Expandible y Pines Interactivos de Ofertas */}
      <View className={`${isRadarCollapsed ? 'h-[62%]' : 'h-[36%]'} w-full relative`}>
        <UniversalMap
          center={courierLocation || DEFAULT_CITY_CENTER}
          zoom={14.5}
          darkMode={darkMode}
          navigationMode={activeOrders.length > 0}
          userLocation={courierLocation}
          courierLocation={courierLocation}
          courierVehicleType={(user as any)?.vehicleType}
          courierTrail={courierTrail}
          origin={mapOrigin}
          liveRouteOrigin={mapLiveRouteOrigin}
          destination={mapDestination}
          selectedOrderId={previewOrder?.orderId || null}
          onOrderMarkerPress={(orderId) => {
            const found = availableOrders.find((o) => o.orderId === orderId);
            if (found) {
              setPreviewOrder(found);
              setIsRadarCollapsed(false);
            }
          }}
          orderMarkers={
            isAvailable
              ? processedOrders.map((o) => ({
                  id: o.orderId,
                  latitude: o.originPoint?.latitude || DEFAULT_CITY_CENTER.latitude,
                  longitude: o.originPoint?.longitude || DEFAULT_CITY_CENTER.longitude,
                  price: o.offeredPrice,
                  serviceType: o.serviceType,
                }))
              : []
          }
        />
      </View>

      {/* Panel Inferior Tipo Cortina con Contador de Ofertas */}
      <View className={`flex-1 rounded-t-3xl -mt-3 shadow-2xl ${darkMode ? 'bg-slate-950' : 'bg-slate-50'}`}>
        {/* Manija de Cortina Desplegable + Contador de Ofertas en Vivo */}
        <TouchableOpacity
          onPress={() => setIsRadarCollapsed((prev) => !prev)}
          activeOpacity={0.8}
          className={`px-4 pt-2.5 pb-2 border-b ${
            darkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          } rounded-t-3xl`}
        >
          <View className="w-12 h-1.5 bg-slate-300 rounded-full self-center mb-2" />
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-row items-center gap-2 flex-1 min-w-0">
              <Text
                className={`text-sm font-black flex-shrink ${darkMode ? 'text-white' : 'text-slate-900'}`}
                numberOfLines={1}
              >
                📡 Radar de Pedidos Cercanos
              </Text>
              <View
                className="px-2 py-0.5 rounded-full"
                style={{ backgroundColor: processedOrders.length > 0 ? '#FF6B00' : '#64748B' }}
              >
                <Text className="text-[11px] font-black text-white">
                  {isAvailable ? processedOrders.length : 0}
                </Text>
              </View>
            </View>
            <Text className="text-[11px] font-bold text-slate-500">
              {isRadarCollapsed ? '🔼 Subir' : '🔽 Mapa'}
            </Text>
          </View>
        </TouchableOpacity>

        {/* Contenido Principal Deslizable */}
        <ScrollView className="flex-1 p-4" contentContainerStyle={{ paddingBottom: 28 }}>
        {/* Sección: Pedidos Activos en Curso */}
        {activeOrders.length > 0 && (
          <View className="mb-6">
            <Text className="text-base font-extrabold text-slate-900 mb-3">
              Entregas en Curso ({activeOrders.length}/3)
            </Text>
            {activeOrders.map((order) => {
              const isPickupPhase = order.status === 'ACCEPTED';
              const targetPoint = isPickupPhase ? order.originPoint : order.destinationPoint;

              return (
                <View
                  key={order.id}
                  className="bg-white border-2 border-primary/30 rounded-3xl p-5 mb-4 shadow-md"
                >
                  <View className="flex-row items-center justify-between mb-2">
                    <View className="flex-row items-center gap-1.5">
                      <View className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                      <Text className="text-xs font-black text-primary uppercase">
                        {formatServiceType(order.serviceType)} • {formatOrderStatus(order.status)}
                      </Text>
                    </View>
                    <Text className="text-lg font-black text-slate-900">
                      ${order.agreedPrice || order.offeredPrice} COP
                    </Text>
                  </View>

                  <View className="bg-slate-50 p-3 rounded-2xl mb-3 border border-slate-100">
                    <Text className="text-xs text-slate-500">
                      {isPickupPhase ? '📍 Dirígete al Punto de Recogida:' : '🏁 Dirígete al Destino de Entrega:'}
                    </Text>
                    <Text className="text-sm font-bold text-slate-900 mt-0.5">
                      {isPickupPhase ? order.originAddress : order.destinationAddress}
                    </Text>
                    {order.descriptionNotes ? (
                      <Text className="text-xs text-slate-600 mt-1.5 italic">
                        Nota: "{order.descriptionNotes}"
                      </Text>
                    ) : null}
                  </View>

                  {/* Botones de Navegación Externa Waze / Google Maps */}
                  {targetPoint && (
                    <View className="flex-row gap-2 mb-3">
                      <TouchableOpacity
                        onPress={() => {
                          const url = `https://www.google.com/maps/dir/?api=1&destination=${targetPoint.latitude},${targetPoint.longitude}&travelmode=driving`;
                          if (Platform.OS === 'web') window.open(url, '_blank');
                          else Linking.openURL(url).catch(() => {});
                        }}
                        className="flex-1 bg-blue-50 border border-blue-200 py-2 rounded-xl items-center flex-row justify-center gap-1"
                      >
                        <Text className="text-xs font-bold text-blue-700">🗺️ Google Maps</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        onPress={() => {
                          const url = `https://waze.com/ul?ll=${targetPoint.latitude},${targetPoint.longitude}&navigate=yes`;
                          if (Platform.OS === 'web') window.open(url, '_blank');
                          else Linking.openURL(url).catch(() => {});
                        }}
                        className="flex-1 bg-cyan-50 border border-cyan-200 py-2 rounded-xl items-center flex-row justify-center gap-1"
                      >
                        <Text className="text-xs font-bold text-cyan-700">🚙 Abrir Waze</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {/* Acciones de Estado del Pedido */}
                  <View className="flex-row gap-2 mt-1">
                    {order.status === 'ACCEPTED' && (
                      <Button
                        title="Llegué al Origen"
                        variant="outline"
                        onPress={() => handleUpdateStatus(order.id, 'ARRIVED_AT_ORIGIN')}
                        className="flex-1 py-2.5"
                      />
                    )}
                    {(order.status === 'ARRIVED_AT_ORIGIN' || order.status === 'PURCHASING') && (
                      <Button
                        title={
                          order.serviceType === 'TRANSPORT'
                            ? 'Pasajero a Bordo (Iniciar Recorrido) 🚀'
                            : 'Paquete Recogido (Iniciar Entrega) 📦'
                        }
                        variant="primary"
                        onPress={() => handleUpdateStatus(order.id, 'PICKED_UP')}
                        className="flex-1 py-2.5"
                      />
                    )}
                    {order.status === 'PICKED_UP' && (
                      <Button
                        title={
                          order.serviceType === 'TRANSPORT'
                            ? 'En Trayecto hacia el Destino 🏁'
                            : 'En Tránsito hacia Entrega 🛵'
                        }
                        variant="primary"
                        onPress={() => handleUpdateStatus(order.id, 'IN_TRANSIT')}
                        className="flex-1 py-2.5"
                      />
                    )}
                    {order.status === 'IN_TRANSIT' && (
                      <Button
                        title="Finalizar con PIN 🔐"
                        variant="primary"
                        onPress={() => {
                          setSelectedOrderIdForPin(order.id);
                          setPinModalVisible(true);
                        }}
                        className="flex-1 py-2.5"
                      />
                    )}

                    <Button
                      title="💬 Chat"
                      variant="secondary"
                      onPress={() => {
                        setSelectedOrderIdForChat(order.id);
                        setChatModalVisible(true);
                      }}
                      className="px-4 py-2.5"
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {/* Filtro activo de Modo Destino (si aplica) */}
        {targetDestination && (
          <View className="flex-row items-center justify-between mb-3">
            <Text className={`text-xs font-bold ${darkMode ? 'text-slate-400' : 'text-slate-500'}`}>
              Filtrado por sector:
            </Text>
            <TouchableOpacity
              onPress={() => setDestModalVisible(true)}
              className="flex-row items-center gap-1 bg-emerald-500/20 px-2.5 py-1 rounded-full"
            >
              <Text className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400" numberOfLines={1}>
                🎯 {targetDestination} ({processedOrders.length})
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {!isAvailable ? (
          <View className={`border rounded-3xl p-8 items-center shadow-sm ${darkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'}`}>
            <Text className="text-3xl mb-2">⏸️</Text>
            <Text className={`text-sm font-bold text-center mb-1 ${darkMode ? 'text-white' : 'text-slate-800'}`}>
              Estás marcado como No Disponible
            </Text>
            <Text className="text-xs text-center text-slate-400 mb-4">
              No recibirás notificaciones ni ofertas nuevas hasta que actives tu estado Disponible.
            </Text>
            <Button
              title="🟢 Activar Disponible Ahora"
              variant="primary"
              onPress={handleToggleAvailability}
              loading={togglingAvailability}
              className="px-6 py-2.5"
            />
          </View>
        ) : processedOrders.length === 0 ? (
          <View className={`border rounded-3xl p-8 items-center shadow-sm ${darkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'}`}>
            <Text className="text-3xl mb-2">📡</Text>
            <Text className={`text-sm font-bold text-center mb-1 ${darkMode ? 'text-white' : 'text-slate-700'}`}>
              {targetDestination && onlyShowMatchingDest
                ? `No hay pedidos hacia "${targetDestination}" en este momento`
                : 'Escaneando la zona...'}
            </Text>
            <Text className={`text-xs text-center ${darkMode ? 'text-slate-400' : 'text-slate-400'}`}>
              {targetDestination && onlyShowMatchingDest
                ? 'Puedes desactivar "Solo Destino" para ver todos los pedidos disponibles.'
                : 'Te avisaremos al instante cuando un cliente cercano solicite un servicio.'}
            </Text>
            {targetDestination && onlyShowMatchingDest && (
              <TouchableOpacity
                onPress={() => setOnlyShowMatchingDest(false)}
                className="mt-3 bg-emerald-600 px-4 py-2 rounded-xl"
              >
                <Text className="text-white font-bold text-xs">Ver Todos los Pedidos</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          processedOrders.map((order) => {
            const hasSubmitted = submittedBids[order.orderId];
            const isEditingCounter = counterOfferOrderId === order.orderId;
            const isDestMatch = targetDestination ? checkDestMatch(order.destinationAddress, targetDestination) : false;

            return (
              <View
                key={order.orderId}
                className={`border rounded-3xl p-5 mb-3 shadow-sm ${
                  hasSubmitted?.lastOfferedBy === 'CLIENT'
                    ? darkMode
                      ? 'bg-slate-900 border-primary shadow-orange-950'
                      : 'bg-orange-50/40 border-primary shadow-orange-100'
                    : isDestMatch
                    ? darkMode
                      ? 'bg-slate-900 border-emerald-500 shadow-emerald-950'
                      : 'bg-emerald-50/50 border-emerald-400 shadow-emerald-100'
                    : darkMode
                    ? 'bg-slate-900 border-slate-800'
                    : 'bg-white border-slate-200'
                }`}
              >
                {/* Badge de coincidencia con Modo Destino (Feature 4) */}
                {isDestMatch && (
                  <View className="bg-emerald-500/20 border border-emerald-500/40 px-3 py-1.5 rounded-xl mb-3 flex-row items-center gap-2">
                    <Text className="text-xs">✨</Text>
                    <Text className={`text-xs font-black ${darkMode ? 'text-emerald-300' : 'text-emerald-800'}`}>
                      ¡Te deja en tu camino hacia {targetDestination}! 🎯
                    </Text>
                  </View>
                )}

                <View className="flex-row items-center justify-between gap-2 mb-2">
                  <View className="flex-row items-center gap-1.5 flex-1 min-w-0">
                    <Text className="text-base">
                      {getServiceIcon(order.serviceType)}
                    </Text>
                    <Text
                      className={`text-xs font-bold uppercase flex-shrink ${darkMode ? 'text-slate-300' : 'text-slate-700'}`}
                      numberOfLines={1}
                    >
                      {formatServiceType(order.serviceType)}
                    </Text>
                  </View>
                  <Text className="text-base font-black text-primary" numberOfLines={1}>
                    ${Number(order.offeredPrice || 0).toLocaleString('es-CO')} COP
                  </Text>
                </View>

                {!hasSufficientBalanceFor(order.offeredPrice) && (
                  <TouchableOpacity
                    onPress={() => router.push('/(courier)/wallet')}
                    className="bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 mb-2 flex-row items-center justify-between gap-2"
                  >
                    <Text className="text-[11px] font-bold text-rose-700 flex-1">
                      ⚠️ Saldo insuficiente para esta oferta (límite -$4.000 COP)
                    </Text>
                    <Text className="text-[11px] font-black text-rose-800 underline">Recargar</Text>
                  </TouchableOpacity>
                )}

                <Text className={`text-xs mb-1 ${darkMode ? 'text-slate-400' : 'text-slate-500'}`} numberOfLines={2}>
                  📍 Desde: <Text className={`font-semibold ${darkMode ? 'text-slate-200' : 'text-slate-800'}`}>{order.originAddress}</Text>
                </Text>
                <Text className={`text-xs font-semibold mb-2 ${darkMode ? 'text-slate-300' : 'text-slate-800'}`} numberOfLines={2}>
                  🏁 Hasta: <Text className={`font-bold ${darkMode ? 'text-white' : 'text-slate-900'}`}>{order.destinationAddress}</Text>
                </Text>

                {/* Botón para previsualizar ruta en el mapa antes de aceptar */}
                <View className="flex-row items-center justify-between mb-3">
                  <TouchableOpacity
                    onPress={() => setPreviewOrder(previewOrder?.orderId === order.orderId ? null : order)}
                    className={`px-3 py-1 rounded-full border flex-row items-center gap-1.5 ${
                      previewOrder?.orderId === order.orderId
                        ? 'bg-blue-600 border-blue-600'
                        : darkMode
                        ? 'bg-slate-800 border-slate-700'
                        : 'bg-blue-50 border-blue-200'
                    }`}
                  >
                    <Text className={`text-[11px] font-bold ${
                      previewOrder?.orderId === order.orderId
                        ? 'text-white'
                        : darkMode
                        ? 'text-blue-400'
                        : 'text-blue-700'
                    }`}>
                      {previewOrder?.orderId === order.orderId ? '🗺️ Ocultar Ruta' : '🗺️ Ver Recorrido en Mapa'}
                    </Text>
                  </TouchableOpacity>
                </View>

                {order.descriptionNotes ? (
                  <Text className={`text-xs p-2.5 rounded-xl mb-3 ${darkMode ? 'bg-slate-800/80 text-slate-300' : 'bg-slate-50 text-slate-600'}`}>
                    "{order.descriptionNotes}"
                  </Text>
                ) : null}

                {/* Editor de oferta / modificación / contraoferta */}
                {isEditingCounter ? (
                  <View className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 mt-1">
                    <View className="flex-row items-center justify-between mb-2">
                      <Text className="text-xs font-black text-slate-800">
                        {hasSubmitted ? 'Modificar Tu Oferta' : 'Tu Contraoferta'} (Base: ${order.offeredPrice.toLocaleString('es-CO')} COP):
                      </Text>
                      <TouchableOpacity
                        onPress={() => setCounterOfferOrderId(null)}
                        className="px-2 py-0.5 rounded-lg bg-slate-200 active:bg-slate-300"
                      >
                        <Text className="text-[11px] font-bold text-slate-600">✕ Cancelar</Text>
                      </TouchableOpacity>
                    </View>

                    {/* Chips de sugerencias rápidas */}
                    <Text className="text-[10px] text-slate-500 font-bold mb-1.5 uppercase">
                      Ajustes rápidos sobre la tarifa:
                    </Text>
                    <View className="flex-row items-center gap-1.5 mb-2.5 flex-wrap">
                      {[500, 1000, 2000, 3000].map((addAmount) => {
                        const baseRef = hasSubmitted?.amount || order.offeredPrice;
                        const totalAmount = baseRef + addAmount;
                        const isSelected = customCounterOffer === totalAmount.toString();
                        return (
                          <TouchableOpacity
                            key={addAmount}
                            onPress={() => setCustomCounterOffer(totalAmount.toString())}
                            className={`px-3 py-1.5 rounded-xl border flex-row items-center gap-1 ${
                              isSelected
                                ? 'bg-primary border-primary shadow-sm'
                                : 'bg-white border-slate-300 active:bg-slate-100'
                            }`}
                          >
                            <Text
                              className={`text-xs font-black ${
                                isSelected ? 'text-white' : 'text-slate-800'
                              }`}
                            >
                              +${addAmount.toLocaleString('es-CO')}
                            </Text>
                            {addAmount === 500 && (
                              <Text
                                className={`text-[9px] font-extrabold px-1 py-0.5 rounded ${
                                  isSelected ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                Sugerido
                              </Text>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    {/* Input para valor personalizado */}
                    <View className="mb-2.5">
                      <Input
                        label="Escribe el valor total que deseas cobrar ($ COP)"
                        keyboardType="numeric"
                        value={
                          customCounterOffer
                            ? parseInt(customCounterOffer.replace(/\D/g, '') || '0', 10).toLocaleString('es-CO')
                            : ''
                        }
                        onChangeText={(val: string) => {
                          const clean = val.replace(/\D/g, '');
                          setCustomCounterOffer(clean);
                        }}
                        placeholder="Ej: 5.500"
                      />
                    </View>

                    <Button
                      title={`${hasSubmitted ? 'Actualizar Oferta' : 'Enviar Contraoferta'}: $${(
                        parseInt(customCounterOffer.replace(/\D/g, '') || '0', 10)
                      ).toLocaleString('es-CO')} COP 🚀`}
                      variant="primary"
                      onPress={() => {
                        const finalAmount = parseInt(customCounterOffer.replace(/\D/g, ''), 10);
                        if (isNaN(finalAmount) || finalAmount < 1000) {
                          if (Platform.OS === 'web') alert('Por favor ingresa un monto válido (mínimo $1.000 COP)');
                          else Alert.alert('Aviso', 'Por favor ingresa un monto válido (mínimo $1.000 COP)');
                          return;
                        }
                        handleSubmitBid(order.orderId, finalAmount);
                        setCounterOfferOrderId(null);
                      }}
                      loading={loadingAction}
                      className="py-2.5"
                    />
                  </View>
                ) : hasSubmitted ? (
                  hasSubmitted.lastOfferedBy === 'CLIENT' ? (
                    <View className="bg-orange-50 border-2 border-primary rounded-2xl p-3.5">
                      <Text className="text-xs font-black text-orange-900">
                        🔥 ¡El cliente contraofertó ${hasSubmitted.amount.toLocaleString('es-CO')} COP!
                      </Text>
                      <Text className="text-[11px] text-orange-700 mt-0.5 mb-3">
                        Puedes aceptar esta tarifa para iniciar ya, o enviar una nueva propuesta.
                      </Text>
                      <View className="flex-row gap-2">
                        <Button
                          title={`✅ Aceptar ($${hasSubmitted.amount.toLocaleString('es-CO')})`}
                          variant="primary"
                          onPress={() => handleAcceptClientCounter(order.orderId, hasSubmitted.bidId, hasSubmitted.amount)}
                          loading={loadingAction}
                          className="flex-1 py-2"
                        />
                        <Button
                          title="💬 Contraofertar"
                          variant="outline"
                          onPress={() => {
                            setCounterOfferOrderId(order.orderId);
                            setCustomCounterOffer((hasSubmitted.amount + 500).toString());
                          }}
                          loading={loadingAction}
                          className="flex-1 py-2"
                        />
                      </View>
                    </View>
                  ) : (
                    <View className="bg-amber-50 border border-amber-200 rounded-2xl p-3 flex-row items-center justify-between gap-2">
                      <View className="flex-1">
                        <Text className="text-xs font-bold text-amber-900">
                          ⏳ Tu oferta: ${hasSubmitted.amount.toLocaleString('es-CO')} COP
                        </Text>
                        <Text className="text-[11px] text-amber-700">
                          Esperando respuesta o contraoferta del cliente...
                        </Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => {
                          setCounterOfferOrderId(order.orderId);
                          setCustomCounterOffer(hasSubmitted.amount.toString());
                        }}
                        className="bg-white border border-amber-400 px-3 py-1.5 rounded-xl active:bg-amber-100"
                      >
                        <Text className="text-xs font-extrabold text-amber-900">✏️ Modificar</Text>
                      </TouchableOpacity>
                    </View>
                  )
                ) : (
                  <View className="flex-row gap-2">
                    {order.serviceType === 'ERRAND' ? (
                      <Button
                        title="Tomar Mandado (Directo)"
                        variant="primary"
                        onPress={() => handleClaimErrand(order.orderId, order.offeredPrice)}
                        loading={loadingAction}
                        className="flex-1 py-2.5"
                      />
                    ) : (
                      <>
                        <Button
                          title={`Aceptar Tarifa ($${order.offeredPrice.toLocaleString('es-CO')})`}
                          variant="primary"
                          onPress={() => handleSubmitBid(order.orderId, order.offeredPrice)}
                          loading={loadingAction}
                          className="flex-1 py-2.5"
                        />
                        <Button
                          title="Contraofertar 💬"
                          variant="outline"
                          onPress={() => {
                            setCounterOfferOrderId(order.orderId);
                            setCustomCounterOffer((order.offeredPrice + 500).toString());
                          }}
                          loading={loadingAction}
                          className="flex-1 py-2.5"
                        />
                      </>
                    )}
                  </View>
                )}
              </View>
            );
          })
        )}
        </ScrollView>
      </View>

      <UniversalBottomSheet
        visible={destModalVisible}
        onClose={() => setDestModalVisible(false)}
        maxHeight="85%"
      >
        <View className={`p-6 flex-1 ${darkMode ? 'bg-slate-900' : 'bg-white'}`}>
          <View className="flex-row items-center justify-between mb-3">
              <View className="flex-row items-center gap-2">
                <Text className="text-2xl">🎯</Text>
                <View>
                  <Text className={`text-lg font-black ${darkMode ? 'text-white' : 'text-slate-900'}`}>
                    Modo Destino
                  </Text>
                  <Text className={`text-xs ${darkMode ? 'text-slate-400' : 'text-slate-500'}`}>
                    Prioriza pedidos en tu camino a casa o zona elegida
                  </Text>
                </View>
              </View>
              <TouchableOpacity
                onPress={() => setDestModalVisible(false)}
                className={`w-8 h-8 rounded-full items-center justify-center ${darkMode ? 'bg-slate-800' : 'bg-slate-100'}`}
              >
                <Text className={`font-bold ${darkMode ? 'text-slate-300' : 'text-slate-600'}`}>✕</Text>
              </TouchableOpacity>
            </View>

            {/* Sectores Rápidos Populares */}
            <Text className={`text-xs font-bold mb-2 ${darkMode ? 'text-slate-300' : 'text-slate-700'}`}>
              Sectores Rápidos:
            </Text>
            <View className="flex-row flex-wrap gap-2 mb-4">
              {['🏠 Casa', '🏢 Centro', '⛪ Cristo Rey', '🏥 Hospital', '🎓 UTCH', '✈️ Aeropuerto', '🌊 Malecón', '🏘️ Niño Jesús', '🏘️ Yesquita'].map((sector) => {
                const name = sector.replace(/^[^\w]+/, '').trim();
                const isSelected = targetDestination?.toLowerCase() === name.toLowerCase();
                return (
                  <TouchableOpacity
                    key={sector}
                    onPress={() => {
                      setTargetDestination(name);
                      setDestModalVisible(false);
                    }}
                    className={`border px-3 py-1.5 rounded-full ${
                      isSelected
                        ? 'bg-emerald-600 border-emerald-500'
                        : darkMode
                        ? 'bg-slate-800 border-slate-700 active:bg-slate-700'
                        : 'bg-slate-100 border-slate-200 active:bg-slate-200'
                    }`}
                  >
                    <Text
                      className={`text-xs font-semibold ${
                        isSelected
                          ? 'text-white font-bold'
                          : darkMode
                          ? 'text-slate-200'
                          : 'text-slate-800'
                      }`}
                    >
                      {sector}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Entrada personalizada de texto */}
            <Text className={`text-xs font-bold mb-1 ${darkMode ? 'text-slate-300' : 'text-slate-700'}`}>
              O escribe un barrio o dirección:
            </Text>
            <View className="flex-row items-center gap-2 mb-4">
              <TextInput
                value={destCustomInput}
                onChangeText={setDestCustomInput}
                placeholder="Ej: Cristo Rey, Medrano, Jardín, Kennedy..."
                placeholderTextColor="#94A3B8"
                className={`flex-1 border rounded-2xl px-4 py-3 text-sm ${
                  darkMode
                    ? 'bg-slate-800 border-slate-700 text-white'
                    : 'bg-slate-50 border-slate-200 text-slate-900'
                }`}
              />
              <Button
                title="Fijar"
                variant="primary"
                onPress={() => {
                  if (destCustomInput.trim()) {
                    setTargetDestination(destCustomInput.trim());
                    setDestCustomInput('');
                    setDestModalVisible(false);
                  }
                }}
                className="px-4 py-3"
              />
            </View>

            {targetDestination && (
              <View className={`border p-3.5 rounded-2xl mb-4 flex-row items-center justify-between ${
                darkMode ? 'bg-emerald-950/40 border-emerald-800' : 'bg-emerald-50 border-emerald-200'
              }`}>
                <View className="flex-1 mr-2">
                  <Text className={`text-xs font-bold ${darkMode ? 'text-emerald-300' : 'text-emerald-900'}`}>
                    Destino Activo: {targetDestination}
                  </Text>
                  <Text className={`text-[11px] ${darkMode ? 'text-emerald-400' : 'text-emerald-700'}`}>
                    Los pedidos hacia este sector se destacan y ordenan primero.
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    setTargetDestination(null);
                    setDestModalVisible(false);
                  }}
                  className="bg-red-500/20 px-3 py-1.5 rounded-full"
                >
                  <Text className="text-xs font-bold text-red-500">Desactivar</Text>
                </TouchableOpacity>
              </View>
            )}

            <Button
              title="Cerrar"
              variant="outline"
              onPress={() => setDestModalVisible(false)}
              className="w-full py-2.5"
            />
        </View>
      </UniversalBottomSheet>

      {/* Modales */}
      <PinModal
        visible={pinModalVisible}
        onVerify={handleVerifyPin}
        onCancel={() => {
          setPinModalVisible(false);
          setSelectedOrderIdForPin(null);
        }}
      />

      {selectedOrderIdForChat && (
        <ChatModal
          visible={chatModalVisible}
          orderId={selectedOrderIdForChat}
          currentUserId={user?.id || ''}
          counterpartName="Cliente"
          onMessagesRead={refreshUnreadChatsCount}
          onClose={() => {
            setChatModalVisible(false);
            setSelectedOrderIdForChat(null);
            refreshUnreadChatsCount();
          }}
        />
      )}

      {/* Bandeja de Todos los Chats */}
      <ChatsModal
        visible={chatsModalVisible}
        onClose={() => setChatsModalVisible(false)}
        onSelectChat={(orderId) => {
          setSelectedOrderIdForChat(orderId);
          setChatModalVisible(true);
        }}
      />

      {/* Menú Lateral Hamburguesa del Conductor */}
      <AppDrawer
        visible={drawerVisible}
        onClose={() => setDrawerVisible(false)}
        user={user}
        isCourier={true}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode(!darkMode)}
        onOpenProfile={() => setProfileModalVisible(true)}
        onOpenChats={() => setChatsModalVisible(true)}
        onOpenHistory={() => setHistoryVisible(true)}
        onOpenDestinationMode={() => setDestModalVisible(true)}
        onOpenDailyEarnings={() => setEarningsModalVisible(true)}
        onOpenRatings={() => setRatingsModalVisible(true)}
        onOpenWallet={() => router.push('/(courier)/wallet')}
        onOpenPqr={() => setPqrModalVisible(true)}
        onLogout={() => {
          logout();
          router.replace('/(auth)/login');
        }}
        unreadChatsCount={unreadChatsCount}
      />

      <ProfileModal
        visible={profileModalVisible}
        onClose={() => setProfileModalVisible(false)}
        onOpenRatings={() => setRatingsModalVisible(true)}
        onOpenWallet={() => router.push('/(courier)/wallet')}
      />

      <DailyEarningsModal
        visible={earningsModalVisible}
        onClose={() => setEarningsModalVisible(false)}
        walletBalance={user?.walletBalance}
      />

      <RatingsModal
        visible={ratingsModalVisible}
        onClose={() => setRatingsModalVisible(false)}
      />

      <HistoryModal
        visible={historyVisible}
        onClose={() => setHistoryVisible(false)}
        isCourier={true}
        onOpenPqr={(orderId) => {
          setSelectedPqrOrderId(orderId);
          setHistoryVisible(false);
          setPqrModalVisible(true);
        }}
        onSelectActiveOrder={async (orderId) => {
          try {
            const res = await api.get<ServiceOrder>(`/api/orders/${orderId}`);
            if (res.data) {
              setActiveOrders((prev) => [res.data, ...prev.filter((o) => o.id !== orderId)]);
              const socket = getSocket();
              socket.emit('order:join', res.data.id);
              locationTracker.startTracking([res.data.id]);
            }
          } catch (err) {
            console.warn('Error al restaurar orden de conductor:', err);
          }
        }}
      />

      <PqrModal
        visible={pqrModalVisible}
        orderId={selectedPqrOrderId || activeOrders[0]?.id || ''}
        isCourier={true}
        onClose={() => {
          setPqrModalVisible(false);
          setSelectedPqrOrderId('');
        }}
        onOpenHistory={() => setHistoryVisible(true)}
      />

      <UpdatePromptModal
        visible={updatePromptVisible}
        versionInfo={versionInfo}
        onClose={() => setUpdatePromptVisible(false)}
      />
    </View>
  );
}
