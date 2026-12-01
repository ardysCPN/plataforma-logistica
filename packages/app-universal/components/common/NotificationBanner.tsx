import React, { useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, Animated, Platform } from 'react-native';

export interface BannerNotification {
  id: string;
  type: 'CHAT' | 'STATUS' | 'BID' | 'INFO';
  title: string;
  message: string;
  onPress?: () => void;
  data?: any;
  /**
   * Clave opcional para actualizar el contenido del banner sin re-animar ni parpadear.
   */
  updatedAt?: number;
}

interface NotificationBannerProps {
  notification: BannerNotification | null;
  onDismiss: () => void;
}

export const NotificationBanner: React.FC<NotificationBannerProps> = ({
  notification,
  onDismiss,
}) => {
  const translateY = useRef(new Animated.Value(-110)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const isVisibleRef = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const handleClose = (expectedId?: string) => {
    clearCloseTimer();
    const closingId = expectedId ?? activeIdRef.current;

    if (activeAnimRef.current) {
      activeAnimRef.current.stop();
      activeAnimRef.current = null;
    }

    const anim = Animated.parallel([
      Animated.timing(translateY, {
        toValue: -110,
        duration: 180,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 160,
        useNativeDriver: true,
      }),
    ]);

    activeAnimRef.current = anim;
    anim.start(({ finished }) => {
      activeAnimRef.current = null;
      // Solo desmontar si la animación terminó y no llegó una notificación más nueva en el interín
      if (finished && (!closingId || activeIdRef.current === closingId)) {
        isVisibleRef.current = false;
        activeIdRef.current = null;
        onDismiss();
      }
    });
  };

  useEffect(() => {
    clearCloseTimer();

    if (notification) {
      const currentKey = `${notification.id}_${notification.updatedAt || ''}`;
      activeIdRef.current = currentKey;

      // Cancelar cualquier animación de cierre en progreso para evitar parpadeo
      if (activeAnimRef.current) {
        activeAnimRef.current.stop();
        activeAnimRef.current = null;
      }

      if (!isVisibleRef.current) {
        isVisibleRef.current = true;
        const enterAnim = Animated.parallel([
          Animated.spring(translateY, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 3,
          }),
          Animated.timing(opacity, {
            toValue: 1,
            duration: 180,
            useNativeDriver: true,
          }),
        ]);
        activeAnimRef.current = enterAnim;
        enterAnim.start(() => {
          activeAnimRef.current = null;
        });
      } else {
        // Ya está visible: mantener fijo en pantalla y solo actualizar el texto suavemente sin parpadeo
        translateY.setValue(0);
        opacity.setValue(1);
      }

      closeTimerRef.current = setTimeout(() => {
        handleClose(currentKey);
      }, 4500);

      return () => {
        clearCloseTimer();
      };
    } else {
      isVisibleRef.current = false;
      activeIdRef.current = null;
      translateY.setValue(-110);
      opacity.setValue(0);
    }
  }, [notification?.id, notification?.updatedAt, notification?.title, notification?.message]);

  if (!notification) return null;

  const getIcon = () => {
    switch (notification.type) {
      case 'CHAT':
        return '💬';
      case 'STATUS':
        return '🛵';
      case 'BID':
        return '💰';
      default:
        return '🔔';
    }
  };

  return (
    <Animated.View
      style={{
        transform: [{ translateY }],
        opacity,
        position: 'absolute',
        top: Platform.OS === 'web' ? 16 : 48,
        left: 16,
        right: 16,
        zIndex: 9999,
      }}
    >
      <TouchableOpacity
        activeOpacity={0.92}
        onPress={() => {
          const cb = notification.onPress;
          handleClose();
          if (cb) cb();
        }}
        className="bg-slate-900/95 backdrop-blur-md border border-slate-700/80 rounded-2xl p-4 shadow-2xl flex-row items-center gap-3"
      >
        <View className="w-10 h-10 rounded-full bg-primary/20 items-center justify-center border border-primary/40">
          <Text className="text-xl">{getIcon()}</Text>
        </View>

        <View className="flex-1">
          <View className="flex-row items-center justify-between">
            <Text className="text-xs font-black text-white" numberOfLines={1}>
              {notification.title}
            </Text>
            <Text className="text-[10px] text-slate-400 font-medium">Ahora</Text>
          </View>
          <Text className="text-xs text-slate-300 mt-0.5" numberOfLines={2}>
            {notification.message}
          </Text>
        </View>

        <TouchableOpacity
          onPress={(e) => {
            e.stopPropagation();
            handleClose();
          }}
          className="p-1 -mr-1"
        >
          <Text className="text-slate-400 font-bold text-xs">✕</Text>
        </TouchableOpacity>
      </TouchableOpacity>
    </Animated.View>
  );
};
