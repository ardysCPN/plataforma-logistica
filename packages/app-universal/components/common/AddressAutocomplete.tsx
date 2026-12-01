import React, { useState, useRef } from 'react';
import { View, Text, TextInput, TouchableOpacity, ActivityIndicator, ScrollView } from 'react-native';
import { geocodingService, GeocodingSuggestion, DEFAULT_CITY_CENTER } from '../../services/geocodingService';
import { GeoPoint } from '@plataforma/shared';

interface AddressAutocompleteProps {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  onSelectLocation: (point: GeoPoint, addressText: string) => void;
  placeholder?: string;
  nearLocation?: GeoPoint | null;
  rightAction?: React.ReactNode;
}

const formatDistanceLabel = (distanceKm?: number): string | null => {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm)) return null;
  if (distanceKm < 1) {
    return `${Math.max(50, Math.round(distanceKm * 1000))} m`;
  }
  if (distanceKm < 100) {
    return `${distanceKm.toFixed(1)} km`;
  }
  return `${Math.round(distanceKm)} km`;
};

export const AddressAutocomplete: React.FC<AddressAutocompleteProps> = ({
  label,
  value,
  onChangeText,
  onSelectLocation,
  placeholder,
  nearLocation,
  rightAction,
}) => {
  const [suggestions, setSuggestions] = useState<GeocodingSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const debounceTimerRef = useRef<any>(null);
  const searchSeqRef = useRef(0);

  const handleInputChange = (text: string) => {
    onChangeText(text);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    if (text.trim().length >= 3) {
      setLoading(true);
      setIsOpen(true);
      const currentSeq = ++searchSeqRef.current;
      debounceTimerRef.current = setTimeout(async () => {
        try {
          const results = await geocodingService.searchAddress(text, nearLocation);
          if (currentSeq !== searchSeqRef.current) return;
          setSuggestions(results);
          setHasSearched(true);
          setIsOpen(true);
        } catch {
          if (currentSeq !== searchSeqRef.current) return;
          setSuggestions([]);
          setHasSearched(true);
          setIsOpen(true);
        } finally {
          if (currentSeq === searchSeqRef.current) {
            setLoading(false);
          }
        }
      }, 320);
    } else {
      setSuggestions([]);
      setHasSearched(false);
      setIsOpen(false);
      setLoading(false);
    }
  };

  const handleSelect = (s: GeocodingSuggestion) => {
    onSelectLocation({ latitude: s.latitude, longitude: s.longitude }, s.shortName || s.displayName);
    setIsOpen(false);
    setSuggestions([]);
  };

  const handleUseManualAddress = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    // Si ya hubo una sugerencia cercana, usar sus coordenadas como referencia; si no, anclar cerca del GPS/ciudad actual
    const anchor = suggestions[0]
      ? { latitude: suggestions[0].latitude, longitude: suggestions[0].longitude }
      : nearLocation || DEFAULT_CITY_CENTER;
    onSelectLocation(anchor, trimmed);
    setIsOpen(false);
  };

  const showManualOption = value.trim().length >= 4 && hasSearched;

  return (
    <View
      className="w-full mb-3 relative"
      style={{
        zIndex: isOpen ? 50 : 1,
        elevation: isOpen ? 30 : 0,
      }}
    >
      <View className="flex-row items-center justify-between mb-1">
        <Text className="text-xs font-bold text-slate-700">{label}</Text>
        {rightAction}
      </View>

      <View className="relative flex-row items-center">
        <TextInput
          value={value}
          onChangeText={handleInputChange}
          onFocus={() => {
            if (suggestions.length > 0 || showManualOption) setIsOpen(true);
          }}
          placeholder={placeholder || 'Buscar calle, barrio o lugar cercano...'}
          placeholderTextColor="#94A3B8"
          className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3 text-sm text-slate-800 pr-10"
        />
        {loading ? (
          <View className="absolute right-3">
            <ActivityIndicator size="small" color="#FF6B00" />
          </View>
        ) : value.length > 0 ? (
          <TouchableOpacity
            onPress={() => {
              onChangeText('');
              setSuggestions([]);
              setHasSearched(false);
              setIsOpen(false);
            }}
            className="absolute right-3 w-6 h-6 rounded-full bg-slate-200 items-center justify-center active:bg-slate-300"
          >
            <Text className="text-slate-600 text-xs font-bold">✕</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Menú Flotante de Sugerencias Locales + OpenStreetMap */}
      {isOpen && (suggestions.length > 0 || showManualOption) && (
        <View
          className="absolute top-[68px] left-0 right-0 bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden"
          style={{ elevation: 30, zIndex: 9999, maxHeight: 260 }}
        >
          <ScrollView
            nestedScrollEnabled={true}
            keyboardShouldPersistTaps="handled"
            className="w-full"
          >
            {suggestions.map((s, idx) => {
              const distLabel = formatDistanceLabel(s.distanceKm);
              return (
                <TouchableOpacity
                  key={`${s.latitude}_${s.longitude}_${idx}`}
                  activeOpacity={0.7}
                  onPress={() => handleSelect(s)}
                  className="px-4 py-2.5 border-b border-slate-100 flex-row items-center gap-2.5 active:bg-orange-50/50"
                >
                  <Text className="text-base">{s.source === 'LOCAL' ? '⭐' : '📍'}</Text>
                  <View className="flex-1">
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="text-xs font-bold text-slate-900 flex-1" numberOfLines={1}>
                        {s.shortName}
                      </Text>
                      {distLabel && (
                        <Text className="text-[10px] font-extrabold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-full">
                          {distLabel}
                        </Text>
                      )}
                    </View>
                    <Text className="text-[11px] text-slate-500 mt-0.5" numberOfLines={1}>
                      {s.city ? `${s.city} • ` : ''}
                      {s.displayName}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}

            {showManualOption && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={handleUseManualAddress}
                className="px-4 py-3 bg-orange-50/70 flex-row items-center gap-2.5 active:bg-orange-100"
              >
                <Text className="text-base">✍️</Text>
                <View className="flex-1">
                  <Text className="text-xs font-extrabold text-primary" numberOfLines={1}>
                    Usar dirección escrita: "{value.trim()}"
                  </Text>
                  <Text className="text-[10px] text-slate-600 mt-0.5">
                    Confirma tu dirección exacta y ajusta el punto tocando el mapa si deseas
                  </Text>
                </View>
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      )}
    </View>
  );
};
