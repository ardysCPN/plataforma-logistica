import React, { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  Image,
  Alert,
  Platform,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useAuthStore } from '../../stores/authStore';
import { Button } from './Button';
import { UniversalBottomSheet } from './UniversalBottomSheet';

interface ProfileModalProps {
  visible: boolean;
  onClose: () => void;
  onOpenRatings?: () => void;
  onOpenWallet?: () => void;
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  visible,
  onClose,
  onOpenRatings,
  onOpenWallet,
}) => {
  const { user, courierProfile, updateAvatar, updateProfile } = useAuthStore();
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [email, setEmail] = useState(user?.email || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [vehicleModel, setVehicleModel] = useState(courierProfile?.vehicleModel || '');
  const [vehicleColor, setVehicleColor] = useState(courierProfile?.vehicleColor || '');
  const [loadingAvatar, setLoadingAvatar] = useState(false);
  const [saving, setSaving] = useState(false);

  const hasEmail = Boolean(user?.email && user.email.trim().length > 0);
  const hasPhone = Boolean(user?.phone && user.phone.trim().length > 0);

  // Sincronizar datos al abrir
  React.useEffect(() => {
    if (visible && user) {
      setFullName(user.fullName || '');
      setEmail(user.email || '');
      setPhone(user.phone || '');
      setVehicleModel(courierProfile?.vehicleModel || '');
      setVehicleColor(courierProfile?.vehicleColor || '');
    }
  }, [visible, user, courierProfile]);

  const handlePickImage = async () => {
    try {
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') {
          Alert.alert('Permiso requerido', 'Necesitamos acceso a tu galería para cambiar tu foto de perfil.');
          return;
        }
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.6,
        base64: true,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        const asset = result.assets[0];
        setLoadingAvatar(true);

        let dataUri = '';
        if (asset.base64) {
          const mime = asset.mimeType || 'image/jpeg';
          dataUri = `data:${mime};base64,${asset.base64}`;
        } else if (asset.uri) {
          dataUri = asset.uri;
        }

        if (dataUri) {
          await updateAvatar(dataUri);
          if (Platform.OS === 'web') alert('Foto de perfil actualizada correctamente.');
          else Alert.alert('Éxito', 'Foto de perfil actualizada correctamente.');
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo actualizar la foto';
      if (Platform.OS === 'web') alert(`Error: ${msg}`);
      else Alert.alert('Error', msg);
    } finally {
      setLoadingAvatar(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!fullName.trim()) {
      Alert.alert('Campo requerido', 'El nombre completo no puede estar vacío');
      return;
    }

    const payload: {
      fullName: string;
      email?: string;
      phone?: string;
      vehicleModel?: string;
      vehicleColor?: string;
    } = {
      fullName: fullName.trim(),
      vehicleModel: vehicleModel.trim() || undefined,
      vehicleColor: vehicleColor.trim() || undefined,
    };

    if (!hasEmail && email.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email.trim())) {
        Alert.alert('Correo inválido', 'Por favor ingresa un correo electrónico válido');
        return;
      }
      payload.email = email.trim();
    }

    if (!hasPhone && phone.trim()) {
      if (phone.trim().length < 7) {
        Alert.alert('Teléfono inválido', 'Por favor ingresa un número de teléfono válido');
        return;
      }
      payload.phone = phone.trim();
    }

    setSaving(true);
    try {
      await updateProfile(payload);
      if (Platform.OS === 'web') alert('Perfil guardado exitosamente.');
      else Alert.alert('Éxito', 'Perfil guardado exitosamente.');
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo actualizar el perfil';
      if (Platform.OS === 'web') alert(`Error: ${msg}`);
      else Alert.alert('Error', msg);
    } finally {
      setSaving(false);
    }
  };

  const isCourier = user?.role === 'COURIER';

  return (
    <UniversalBottomSheet visible={visible} onClose={onClose} maxHeight="92%" height="85%">
      <View className="p-6 flex-1">
          {/* Header */}
          <View className="flex-row items-center justify-between pb-3 border-b border-slate-100 mb-4">
            <View>
              <Text className="text-xl font-black text-slate-900">👤 Mi Perfil</Text>
              <Text className="text-xs text-slate-500">Gestiona tu identidad y datos del servicio</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              className="w-9 h-9 bg-slate-100 rounded-full items-center justify-center active:bg-slate-200"
            >
              <Text className="text-slate-600 font-bold text-base">✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} className="space-y-4 flex-1">
            {/* Foto de Perfil */}
            <View className="items-center justify-center py-2">
              <View className="relative">
                {user?.avatarUrl ? (
                  <Image
                    source={{ uri: user.avatarUrl }}
                    className="w-24 h-24 rounded-full border-4 border-primary"
                    resizeMode="cover"
                  />
                ) : (
                  <View className="w-24 h-24 rounded-full bg-slate-800 border-4 border-primary items-center justify-center">
                    <Text className="text-3xl font-black text-white">
                      {(user?.fullName || 'U').charAt(0).toUpperCase()}
                    </Text>
                  </View>
                )}

                {loadingAvatar && (
                  <View className="absolute inset-0 bg-black/50 rounded-full items-center justify-center">
                    <ActivityIndicator color="#ffffff" />
                  </View>
                )}

                <TouchableOpacity
                  onPress={handlePickImage}
                  disabled={loadingAvatar}
                  className="absolute bottom-0 right-0 bg-primary p-2 rounded-full border-2 border-white shadow-md active:opacity-80"
                >
                  <Text className="text-white text-xs">📷</Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity onPress={handlePickImage} className="mt-2">
                <Text className="text-primary font-bold text-xs">
                  {loadingAvatar ? 'Subiendo imagen...' : 'Cambiar Foto de Perfil'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Badges de rol y estado */}
            <View className="flex-row items-center justify-center flex-wrap gap-2 mb-2">
              <View className="bg-orange-100 px-3 py-1 rounded-full border border-orange-200 flex-row items-center gap-1.5">
                <Text className="text-[11px] font-bold text-orange-800">
                  {isCourier ? '🛵 Conductor DOMY' : '👤 Cliente DOMY'}
                </Text>
                {isCourier && (
                  <View
                    className="w-4 h-4 rounded-full bg-primary items-center justify-center"
                    style={{ backgroundColor: '#FF6B00' }}
                  >
                    <Text className="text-white text-[9px] font-black">✓</Text>
                  </View>
                )}
              </View>
              {isCourier && (
                <TouchableOpacity
                  onPress={() => {
                    if (onOpenRatings) {
                      onClose();
                      onOpenRatings();
                    }
                  }}
                  className="bg-emerald-100 px-3 py-1 rounded-full border border-emerald-200 active:bg-emerald-200"
                >
                  <Text className="text-[11px] font-bold text-emerald-800">
                    ⭐ {(Number(user?.ratingAvg) || 5.0).toFixed(1)} ({user?.ratingCount || 0} reseñas) ›
                  </Text>
                </TouchableOpacity>
              )}
            </View>

            {/* Tarjeta de Saldo en Billetera dentro del Perfil del Conductor */}
            {isCourier && (
              <View
                className={`rounded-2xl p-4 mb-2 border flex-row items-center justify-between ${
                  Number(user?.walletBalance || 0) < 0
                    ? 'bg-rose-50 border-rose-200'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <View className="flex-1 mr-2">
                  <Text className="text-[11px] font-bold text-slate-500">Saldo en Billetera</Text>
                  <Text
                    className={`text-lg font-black ${
                      Number(user?.walletBalance || 0) < 0 ? 'text-rose-600' : 'text-primary'
                    }`}
                  >
                    ${Number(user?.walletBalance || 0).toLocaleString('es-CO')} COP
                  </Text>
                  <Text className="text-[10px] text-slate-500 mt-0.5">
                    Límite de crédito negativo permitido: -$4.000 COP
                  </Text>
                </View>
                {onOpenWallet && (
                  <TouchableOpacity
                    onPress={() => {
                      onClose();
                      onOpenWallet();
                    }}
                    className="bg-primary px-3.5 py-2 rounded-xl active:opacity-85"
                    style={{ backgroundColor: '#FF6B00' }}
                  >
                    <Text className="text-white font-bold text-xs">+ Recargar</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* Formulario */}
            <View className="space-y-3">
              <View>
                <Text className="text-xs font-bold text-slate-600 mb-1">Nombre Completo *</Text>
                <TextInput
                  value={fullName}
                  onChangeText={setFullName}
                  placeholder="Tu nombre completo"
                  placeholderTextColor="#94a3b8"
                  className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-slate-800 font-medium"
                />
              </View>

              <View>
                <View className="flex-row items-center justify-between mb-1">
                  <Text className="text-xs font-bold text-slate-600">Correo Electrónico</Text>
                  {hasEmail && (
                    <Text className="text-[10px] font-bold text-slate-400">🔒 Registrado</Text>
                  )}
                </View>
                <TextInput
                  value={email}
                  onChangeText={setEmail}
                  editable={!hasEmail}
                  placeholder={hasEmail ? '' : 'Ingresa tu correo electrónico'}
                  placeholderTextColor="#94a3b8"
                  keyboardType="email-address"
                  className={`${hasEmail ? 'bg-slate-100 text-slate-500' : 'bg-slate-50 text-slate-800'} border border-slate-200 rounded-xl px-3.5 py-2.5 font-medium`}
                />
                {!hasEmail && (
                  <Text className="text-[11px] text-primary mt-1">
                    * Puedes agregar tu correo ahora para recibir recibos y notificaciones.
                  </Text>
                )}
              </View>

              <View>
                <View className="flex-row items-center justify-between mb-1">
                  <Text className="text-xs font-bold text-slate-600">Teléfono</Text>
                  {hasPhone && (
                    <Text className="text-[10px] font-bold text-emerald-700">🔒 Verificado</Text>
                  )}
                </View>
                <TextInput
                  value={phone}
                  onChangeText={setPhone}
                  editable={!hasPhone}
                  placeholder={hasPhone ? '' : 'Ej. 3001234567'}
                  placeholderTextColor="#94a3b8"
                  keyboardType="phone-pad"
                  className={`${hasPhone ? 'bg-slate-100 text-slate-500' : 'bg-slate-50 text-slate-800'} border border-slate-200 rounded-xl px-3.5 py-2.5 font-medium`}
                />
                {!hasPhone && (
                  <Text className="text-[11px] text-primary mt-1">
                    * Ingresa tu número de teléfono de contacto.
                  </Text>
                )}
              </View>

              {/* Datos de Conductor */}
              {isCourier && (
                <View className="bg-slate-50 border border-slate-200 rounded-2xl p-4 mt-2 space-y-3">
                  <Text className="text-xs font-black text-slate-700 uppercase tracking-wider">
                    🛵 Información del Vehículo
                  </Text>

                  <View className="flex-row gap-2">
                    <View className="flex-1">
                      <Text className="text-[11px] font-bold text-slate-500 mb-1">Tipo</Text>
                      <TextInput
                        value={courierProfile?.vehicleType || 'MOTO'}
                        editable={false}
                        className="bg-slate-100 border border-slate-200 rounded-xl px-3 py-2 text-slate-700 text-xs font-bold"
                      />
                    </View>
                    <View className="flex-1">
                      <Text className="text-[11px] font-bold text-slate-500 mb-1">Placa</Text>
                      <TextInput
                        value={courierProfile?.vehiclePlate || 'N/A'}
                        editable={false}
                        className="bg-amber-100 border border-amber-300 rounded-xl px-3 py-2 text-amber-900 text-xs font-black tracking-widest text-center"
                      />
                    </View>
                  </View>

                  <View>
                    <Text className="text-[11px] font-bold text-slate-600 mb-1">Modelo de Vehículo (Marca / Línea)</Text>
                    <TextInput
                      value={vehicleModel}
                      onChangeText={setVehicleModel}
                      placeholder="Ej: Chevrolet Spark GT / Yamaha NMax"
                      placeholderTextColor="#94a3b8"
                      className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium"
                    />
                  </View>

                  <View>
                    <Text className="text-[11px] font-bold text-slate-600 mb-1">Color del Vehículo</Text>
                    <TextInput
                      value={vehicleColor}
                      onChangeText={setVehicleColor}
                      placeholder="Ej: Rojo metalizado / Negro"
                      placeholderTextColor="#94a3b8"
                      className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium"
                    />
                  </View>
                </View>
              )}
            </View>

            <View className="pt-4 pb-2">
              <Button
                title="Guardar Cambios"
                onPress={handleSaveProfile}
                loading={saving}
                className="w-full"
              />
            </View>
          </ScrollView>
      </View>
    </UniversalBottomSheet>
  );
};
