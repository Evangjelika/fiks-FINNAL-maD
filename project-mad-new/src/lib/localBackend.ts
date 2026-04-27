import AsyncStorage from '@react-native-async-storage/async-storage';

import { distanceKm } from '@/lib/geo';
import { getFeaturedRestaurantDeals } from '@/lib/deals';
import type { AppUser, Food, MealOrder, OrderStatus } from '@/types';

type LocalFood = Food & {
  createdBy?: string;
  createdAt?: number;
  providerId?: string;
};

type LocalOrder = MealOrder & {
  userId: string;
};

type StoredUserRecord = {
  user: AppUser;
  password: string;
};

type ProviderRecord = {
  _id: string;
  name: string;
  lat: number;
  lng: number;
  ownerUserId?: string;
};

type SchedulerPref = {
  _id: string;
  userId: string;
  preferredCuisine: 'indonesian' | 'western' | 'all';
  preferredDiscount: number;
  notificationEnabled: boolean;
};

type ScheduledClaim = {
  _id: string;
  userId: string;
  foodId: string;
  scheduledTime: number;
  status: 'pending' | 'notified' | 'claimed' | 'missed' | 'cancelled';
  reason: string;
  food?: { name: string; discount: number; isFreeFood: boolean };
};

type LocalStore = {
  users: StoredUserRecord[];
  foods: LocalFood[];
  orders: LocalOrder[];
  providers: ProviderRecord[];
  schedulerPrefs: SchedulerPref[];
  scheduledClaims: ScheduledClaim[];
};

const KEY = 'zerobite.local.backend';

const defaultStore: LocalStore = {
  users: [],
  foods: [],
  orders: [],
  providers: [],
  schedulerPrefs: [],
  scheduledClaims: [],
};

function id(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeFood(food: Partial<LocalFood> & { _id: string }): LocalFood {
  return {
    _id: food._id,
    name: food.name ?? 'Menu baru',
    restaurantName: food.restaurantName ?? 'ZeroBite',
    imageUrl: food.imageUrl ?? 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1200&q=80',
    lat: typeof food.lat === 'number' ? food.lat : 0,
    lng: typeof food.lng === 'number' ? food.lng : 0,
    cuisine: food.cuisine ?? 'indonesian',
    description: food.description,
    category: food.category,
    allergens: food.allergens,
    originalPrice: typeof food.originalPrice === 'number' ? food.originalPrice : 0,
    discount: typeof food.discount === 'number' ? food.discount : 0,
    isFreeFood: Boolean(food.isFreeFood),
    isEditedByAdmin: food.isEditedByAdmin,
    deletedAt: food.deletedAt,
    sourceKey: food.sourceKey,
    createdBy: food.createdBy,
    createdAt: food.createdAt ?? Date.now(),
    providerId: food.providerId,
  };
}

function seedFoods(): LocalFood[] {
  return getFeaturedRestaurantDeals().map((deal, index) => normalizeFood({
    _id: deal.sourceKey ?? deal._id,
    name: deal.name,
    restaurantName: deal.restaurantName,
    imageUrl: deal.imageUrl,
    lat: deal.lat,
    lng: deal.lng,
    cuisine: deal.cuisine,
    description: `${deal.name} dari ${deal.restaurantName}`,
    category: deal.cuisine === 'indonesian' ? 'Makanan Indonesia' : 'Makanan Western',
    allergens: deal.cuisine === 'indonesian' ? 'Cek bahan makanan sebelum claim' : 'Cek bahan makanan sebelum claim',
    originalPrice: deal.originalPrice,
    discount: deal.discount,
    isFreeFood: deal.isFreeFood,
    sourceKey: deal.sourceKey,
    createdBy: index % 2 === 0 ? 'seed-provider-1' : 'seed-provider-2',
    createdAt: Date.now() - index * 60_000,
    providerId: index % 2 === 0 ? 'seed-provider-1' : 'seed-provider-2',
  }));
}

function seedProviders(): ProviderRecord[] {
  const foods = seedFoods();
  return foods.slice(0, 6).map((food, index) => ({
    _id: `seed-provider-${index + 1}`,
    name: food.restaurantName ?? `Provider ${index + 1}`,
    lat: food.lat,
    lng: food.lng,
    ownerUserId: undefined,
  }));
}

async function readStore(): Promise<LocalStore> {
  const raw = await AsyncStorage.getItem(KEY);
  if (!raw) {
    return {
      ...defaultStore,
      foods: seedFoods(),
      providers: seedProviders(),
    };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<LocalStore>;
    return {
      users: parsed.users ?? [],
      foods: parsed.foods?.map(normalizeFood) ?? seedFoods(),
      orders: parsed.orders ?? [],
      providers: parsed.providers ?? seedProviders(),
      schedulerPrefs: parsed.schedulerPrefs ?? [],
      scheduledClaims: parsed.scheduledClaims ?? [],
    };
  } catch {
    return {
      ...defaultStore,
      foods: seedFoods(),
      providers: seedProviders(),
    };
  }
}

async function writeStore(store: LocalStore) {
  await AsyncStorage.setItem(KEY, JSON.stringify(store));
}

async function updateStore(mutator: (store: LocalStore) => LocalStore | Promise<LocalStore>) {
  const current = await readStore();
  const next = await mutator(current);
  await writeStore(next);
  return next;
}

function buildEligibleStatus(input: {
  income: number;
  dependents: number;
  employmentStatus: string;
  claimHistory: number;
}) {
  let score = 0;
  const reasons: string[] = [];

  if (input.income < 3_000_000) {
    score += 35;
    reasons.push('Low income threshold met.');
  } else if (input.income < 5_000_000) {
    score += 20;
    reasons.push('Middle-low income tier.');
  }

  if (input.dependents > 2) {
    score += 30;
    reasons.push('Dependents are above 2.');
  } else if (input.dependents > 0) {
    score += 15;
  }

  const normalizedEmployment = input.employmentStatus.toLowerCase();
  if (normalizedEmployment.includes('unemployed')) {
    score += 25;
    reasons.push('Unemployed status increases support priority.');
  } else if (normalizedEmployment.includes('part')) {
    score += 15;
  } else if (normalizedEmployment.includes('informal')) {
    score += 10;
  }

  if (input.claimHistory > 30) {
    score -= 25;
    reasons.push('High historical claims reduce priority.');
  } else if (input.claimHistory > 10) {
    score -= 10;
  }

  if (score >= 60) return { score, status: 'Eligible' as const, reasons };
  if (score >= 35) return { score, status: 'Limited Access' as const, reasons };
  return { score, status: 'Not Eligible' as const, reasons };
}

function extractLatestUserMessage(message: string) {
  const lines = message
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line.toLowerCase().startsWith('user:')) {
      return line.slice(5).trim();
    }
  }

  return message.trim();
}

function localChatReply(message: string) {
  const latestQuestion = extractLatestUserMessage(message);
  const lower = latestQuestion.toLowerCase();

  if (lower.includes('diet') || lower.includes('kalori') || lower.includes('sehat')) {
    return 'Rekomendasi menu diet: 1) Salad ayam panggang, 2) Sup bening + tahu/tempe, 3) Nasi merah porsi kecil + ikan bakar. Pilih yang protein tinggi, sayur banyak, dan hindari minuman manis.';
  }

  if (lower.includes('rekomendasi') && (lower.includes('makan') || lower.includes('menu'))) {
    return 'Coba pilih menu dengan diskon tinggi tapi tetap seimbang: protein (ayam/ikan/tahu), sayur, dan karbo secukupnya. Kalau mau, sebutkan targetmu (diet, hemat, atau tinggi protein) biar saya kasih opsi lebih spesifik.';
  }

  if (lower.includes('claim')) {
    return 'Untuk claim, buka menu Detail, pesan makanan, lalu tunjukkan QR ke provider untuk scan.';
  }
  if (lower.includes('eligibility')) {
    return 'Eligibility dihitung dari income, dependents, status pekerjaan, dan riwayat claim.';
  }
  if (lower.includes('provider')) {
    return 'Provider bisa menambah menu di dashboard Provider dan scan QR pembeli lewat menu Scan.';
  }
  return 'Saya siap bantu. Coba tanya spesifik, misalnya: cara claim, status eligibility, provider terdekat, atau rekomendasi menu diet.';
}

export async function runLocalConvexCall(kind: 'query' | 'mutation' | 'action', functionName: string, args: Record<string, unknown>) {
  void kind;

  switch (functionName) {
    case 'eligibility:check': {
      const result = buildEligibleStatus({
        income: Number(args.income ?? 0),
        dependents: Number(args.dependents ?? 0),
        employmentStatus: String(args.employmentStatus ?? ''),
        claimHistory: Number(args.claimHistory ?? 0),
      });
      return {
        ...result,
        addressChecked: String(args.address ?? ''),
      };
    }

    case 'ai:chatbot':
      return { reply: localChatReply(String(args.message ?? '')) };

    case 'ai:analyzeFoodImage':
      return {
        name: 'Menu hasil analisis',
        description: 'Gambar terdeteksi sebagai menu makanan siap tampil.',
        category: 'Makanan',
        allergens: 'Periksa bahan sebelum konsumsi.',
      };

    case 'users:register': {
      const store = await updateStore(async (current) => {
        const users = [...current.users];
        const email = String(args.email ?? '').toLowerCase();
        if (users.some((entry) => entry.user.email.toLowerCase() === email)) {
          return current;
        }

        const user: AppUser = {
          _id: id('local-user'),
          name: String(args.name ?? ''),
          email: String(args.email ?? ''),
          type: String(args.type ?? 'individual') as AppUser['type'],
          income: Number(args.income ?? 0),
          dependents: Number(args.dependents ?? 0),
          employmentStatus: String(args.employmentStatus ?? ''),
          address: String(args.address ?? ''),
          eligibilityStatus: String(args.eligibilityStatus ?? 'Limited Access') as AppUser['eligibilityStatus'],
        };

        users.push({ user, password: String(args.password ?? '') });
        return { ...current, users };
      });

      const user = store.users.find((entry) => entry.user.email.toLowerCase() === String(args.email ?? '').toLowerCase())?.user;
      if (!user) {
        return { ok: false, message: 'Email sudah terdaftar.' };
      }
      return { ok: true, user };
    }

    case 'users:login': {
      const store = await readStore();
      const match = store.users.find(
        (entry) => entry.user.email.toLowerCase() === String(args.email ?? '').toLowerCase() && entry.password === String(args.password ?? ''),
      );
      return match?.user ?? null;
    }

    case 'foods:seedFeaturedFoods': {
      const items = Array.isArray(args.items) ? args.items : [];
      await updateStore(async (current) => {
        const foods = [...current.foods];
        for (const item of items as Array<Record<string, unknown>>) {
          const sourceKey = String(item.sourceKey ?? item._id ?? id('featured'));
          const normalized = normalizeFood({
            _id: sourceKey,
            sourceKey,
            name: String(item.name ?? 'Menu'),
            restaurantName: String(item.restaurantName ?? 'ZeroBite'),
            imageUrl: String(item.imageUrl ?? ''),
            lat: Number(item.lat ?? 0),
            lng: Number(item.lng ?? 0),
            cuisine: String(item.cuisine ?? 'indonesian') as LocalFood['cuisine'],
            originalPrice: Number(item.originalPrice ?? 0),
            discount: Number(item.discount ?? 0),
            isFreeFood: Boolean(item.isFreeFood),
            createdBy: 'seed-admin',
            createdAt: Date.now(),
          });
          const idx = foods.findIndex((food) => food._id === normalized._id || food.sourceKey === normalized.sourceKey);
          if (idx >= 0) foods[idx] = normalized;
          else foods.push(normalized);
        }
        return { ...current, foods };
      });
      return { ok: true };
    }

    case 'providers:seedDefault':
      return { ok: true };

    case 'foods:getFoods': {
      const store = await readStore();
      return store.foods.filter((food) => !food.deletedAt);
    }

    case 'providers:nearby': {
      const store = await readStore();
      const lat = Number(args.lat ?? 0);
      const lng = Number(args.lng ?? 0);
      const radiusKm = Number(args.radiusKm ?? 15);
      return store.providers
        .map((provider) => ({
          ...provider,
          distanceKm: distanceKm(lat, lng, provider.lat, provider.lng),
        }))
        .filter((provider) => provider.distanceKm <= radiusKm)
        .sort((a, b) => a.distanceKm - b.distanceKm);
    }

    case 'providers:ensureForUser': {
      const store = await updateStore(async (current) => {
        const ownerUserId = String(args.userId ?? '');
        const name = String(args.name ?? 'Provider');
        const lat = Number(args.lat ?? 0);
        const lng = Number(args.lng ?? 0);
        const providers = [...current.providers];
        const existingIdx = providers.findIndex((provider) => provider.ownerUserId === ownerUserId);
        const provider = {
          _id: existingIdx >= 0 ? providers[existingIdx]._id : id('local-provider'),
          name,
          lat,
          lng,
          ownerUserId,
        } satisfies ProviderRecord;

        if (existingIdx >= 0) providers[existingIdx] = provider;
        else providers.push(provider);
        return { ...current, providers };
      });
      const ownerUserId = String(args.userId ?? '');
      return store.providers.find((provider) => provider.ownerUserId === ownerUserId) ?? null;
    }

    case 'foods:addFoodAsProvider':
    case 'foods:addFood': {
      const store = await updateStore(async (current) => {
        const foods = [...current.foods];
        const restaurantName = String(args.restaurantName ?? 'ZeroBite');
        const sourceKey = id('local-food');
        const food = normalizeFood({
          _id: sourceKey,
          sourceKey,
          name: String(args.name ?? 'Menu baru'),
          restaurantName,
          imageUrl: String(args.imageUrl ?? ''),
          lat: Number(args.lat ?? 0),
          lng: Number(args.lng ?? 0),
          cuisine: String(args.cuisine ?? 'indonesian') as LocalFood['cuisine'],
          description: String(args.description ?? ''),
          category: String(args.category ?? ''),
          allergens: String(args.allergens ?? ''),
          originalPrice: Number(args.originalPrice ?? 0),
          discount: Number(args.discount ?? 0),
          isFreeFood: Boolean(args.isFreeFood),
          createdBy: String(args.providerUserId ?? args.adminId ?? 'local-admin'),
          createdAt: Date.now(),
          providerId: String(args.providerId ?? ''),
        });
        foods.unshift(food);
        return { ...current, foods };
      });
      return store.foods[0];
    }

    case 'foods:updateFood': {
      const store = await updateStore(async (current) => {
        const foods = current.foods.map((food) => {
          if (food._id !== String(args.foodId ?? '')) return food;
          return normalizeFood({
            ...food,
            name: String(args.name ?? food.name),
            restaurantName: String(args.restaurantName ?? food.restaurantName ?? ''),
            imageUrl: String(args.imageUrl ?? food.imageUrl ?? ''),
            lat: Number(args.lat ?? food.lat),
            lng: Number(args.lng ?? food.lng),
            cuisine: String(args.cuisine ?? food.cuisine) as LocalFood['cuisine'],
            description: String(args.description ?? food.description ?? ''),
            category: String(args.category ?? food.category ?? ''),
            allergens: String(args.allergens ?? food.allergens ?? ''),
            originalPrice: Number(args.originalPrice ?? food.originalPrice ?? 0),
            discount: Number(args.discount ?? food.discount),
            isFreeFood: Boolean(args.isFreeFood ?? food.isFreeFood),
            isEditedByAdmin: true,
          });
        });
        return { ...current, foods };
      });
      return store.foods.find((food) => food._id === String(args.foodId ?? '')) ?? null;
    }

    case 'foods:deleteFood': {
      await updateStore(async (current) => ({
        ...current,
        foods: current.foods.map((food) => (food._id === String(args.foodId ?? '') ? { ...food, deletedAt: Date.now() } : food)),
      }));
      return { ok: true };
    }

    case 'orders:create': {
      const store = await updateStore(async (current) => {
        const userId = String(args.userId ?? '');
        const foodId = String(args.foodId ?? '');
        const orders = [...current.orders];
        const existing = orders.find((order) => order.userId === userId && order.foodId === foodId && order.status !== 'completed');
        if (existing) return current;

        const created: LocalOrder = {
          id: id('local-order'),
          userId,
          foodId,
          foodName: String(args.foodName ?? 'Menu'),
          priceLabel: String(args.priceLabel ?? 'Rp0'),
          status: String(args.initialStatus ?? 'pending') as OrderStatus,
          claimCode: String(args.claimCode ?? `QR-${Math.random().toString(36).slice(2, 10).toUpperCase()}`),
          createdAt: Date.now(),
        };
        orders.unshift(created);
        return { ...current, orders };
      });
      return store.orders[0];
    }

    case 'orders:listByUser': {
      const store = await readStore();
      return store.orders
        .filter((order) => order.userId === String(args.userId ?? ''))
        .sort((a, b) => b.createdAt - a.createdAt);
    }

    case 'orders:updateStatus': {
      await updateStore(async (current) => ({
        ...current,
        orders: current.orders.map((order) => (order.id === String(args.orderId ?? '') ? { ...order, status: String(args.status ?? 'pending') as OrderStatus } : order)),
      }));
      return { ok: true };
    }

    case 'orders:claimByCode':
      return { ok: true };

    case 'orders:verifyByCode': {
      await updateStore(async (current) => ({
        ...current,
        orders: current.orders.map((order) => (order.claimCode === String(args.claimCode ?? '') ? { ...order, status: 'approved' } : order)),
      }));
      return { success: true };
    }

    case 'claims:claimFood': {
      const code = `QR-${String(args.foodId ?? 'FOOD').slice(-6).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      return { qrCode: code };
    }

    case 'claims:verifyClaimByQr':
      return { success: true };

    case 'scheduler:getUserPreferences': {
      const store = await readStore();
      const userId = String(args.userId ?? '');
      return (
        store.schedulerPrefs.find((pref) => pref.userId === userId) ?? {
          _id: id('local-pref'),
          userId,
          preferredCuisine: 'all',
          preferredDiscount: 50,
          notificationEnabled: true,
        }
      );
    }

    case 'scheduler:getScheduledClaims': {
      const store = await readStore();
      return store.scheduledClaims.filter((claim) => claim.userId === String(args.userId ?? ''));
    }

    case 'scheduler:updateUserPreferences': {
      const store = await updateStore(async (current) => {
        const userId = String(args.userId ?? '');
        const next: SchedulerPref = {
          _id: current.schedulerPrefs.find((pref) => pref.userId === userId)?._id ?? id('local-pref'),
          userId,
          preferredCuisine: (String(args.preferredCuisine ?? 'all') as SchedulerPref['preferredCuisine']),
          preferredDiscount: Number(args.preferredDiscount ?? 50),
          notificationEnabled: Boolean(args.notificationEnabled ?? true),
        };
        const schedulerPrefs = current.schedulerPrefs.filter((pref) => pref.userId !== userId);
        schedulerPrefs.push(next);
        return { ...current, schedulerPrefs };
      });
      return store.schedulerPrefs.find((pref) => pref.userId === String(args.userId ?? '')) ?? null;
    }

    case 'scheduler:generateSmartSchedule': {
      const store = await updateStore(async (current) => {
        const userId = String(args.userId ?? '');
        const food = current.foods.find((item) => !item.deletedAt) ?? seedFoods()[0];
        if (!food) return current;

        const claim: ScheduledClaim = {
          _id: id('local-schedule'),
          userId,
          foodId: food._id,
          scheduledTime: Date.now() + 60 * 60 * 1000,
          status: 'pending',
          reason: 'Auto-generated local schedule',
          food: { name: food.name, discount: food.discount, isFreeFood: food.isFreeFood },
        };
        return { ...current, scheduledClaims: [claim, ...current.scheduledClaims.filter((item) => item.userId !== userId)] };
      });
      return {
        message: store.scheduledClaims.length > 0 ? 'Jadwal claim berhasil dibuat.' : 'Tidak ada makanan yang bisa dijadwalkan.',
      };
    }

    case 'scheduler:cancelScheduledClaim': {
      const scheduleId = String(args.scheduleId ?? '');
      await updateStore(async (current) => ({
        ...current,
        scheduledClaims: current.scheduledClaims.map((claim) => (claim._id === scheduleId ? { ...claim, status: 'cancelled' } : claim)),
      }));
      return { success: true, message: 'Jadwal berhasil dibatalkan.' };
    }

    default:
      return null;
  }
}
