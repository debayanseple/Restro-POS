import { DEFAULT_RESTAURANT_SETTINGS, type RestaurantSettings } from "@/lib/restaurant-settings"
import { readStore, tenantFile } from "@/lib/serverless-store"

export function getQrSettings(restaurantId: string) {
  const settings = {
    ...DEFAULT_RESTAURANT_SETTINGS,
    ...readStore<Partial<RestaurantSettings>>(tenantFile("settings.json", restaurantId), {}),
  }
  const {
    restaurantName, outletName, qrOrderingEnabled, isAcceptingOrders, qrRequireTable,
    qrWaiterCallEnabled, qrCleanTableEnabled, qrBillRequestEnabled, cgstRate, sgstRate,
    address, cityState, pinCode, phone, gstin, fssaiNumber, receiptHeaderNote, receiptFooterNote,
  } = settings
  return {
    restaurantName, outletName, qrOrderingEnabled, isAcceptingOrders, qrRequireTable,
    qrWaiterCallEnabled, qrCleanTableEnabled, qrBillRequestEnabled, cgstRate, sgstRate,
    address, cityState, pinCode, phone, gstin, fssaiNumber, receiptHeaderNote, receiptFooterNote,
  }
}
