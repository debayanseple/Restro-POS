-- Align the order tables with the field names used by the application API
-- (snake_case), so a database built from this repository accepts order writes.

-- Order
ALTER TABLE "Order" RENAME COLUMN "restaurantId" TO "restaurant_id";
ALTER TABLE "Order" RENAME COLUMN "outletId" TO "outlet_id";
ALTER TABLE "Order" RENAME COLUMN "userId" TO "user_id";
ALTER TABLE "Order" RENAME COLUMN "orderType" TO "order_type";
ALTER TABLE "Order" RENAME COLUMN "tableId" TO "table_id";
ALTER TABLE "Order" RENAME COLUMN "totalAmount" TO "total_amount";
ALTER TABLE "Order" RENAME COLUMN "taxAmount" TO "tax_amount";
ALTER TABLE "Order" RENAME COLUMN "discountAmount" TO "discount_amount";
ALTER TABLE "Order" RENAME COLUMN "paymentStatus" TO "payment_status";
ALTER TABLE "Order" RENAME COLUMN "paymentMethod" TO "payment_method";
ALTER TABLE "Order" RENAME COLUMN "orderNumber" TO "order_number";
ALTER TABLE "Order" RENAME COLUMN "createdAt" TO "created_at";
ALTER TABLE "Order" RENAME COLUMN "updatedAt" TO "updated_at";

-- OrderItem
ALTER TABLE "OrderItem" RENAME COLUMN "orderId" TO "order_id";
ALTER TABLE "OrderItem" RENAME COLUMN "menuItemId" TO "menu_item_id";
ALTER TABLE "OrderItem" RENAME COLUMN "unitPrice" TO "unit_price";
ALTER TABLE "OrderItem" RENAME COLUMN "specialInstructions" TO "special_instructions";
ALTER TABLE "OrderItem" RENAME COLUMN "createdAt" TO "created_at";
ALTER TABLE "OrderItem" RENAME COLUMN "kDSTicketId" TO "kds_ticket_id";

-- Payment
ALTER TABLE "Payment" RENAME COLUMN "orderId" TO "order_id";
ALTER TABLE "Payment" RENAME COLUMN "restaurantId" TO "restaurant_id";
ALTER TABLE "Payment" RENAME COLUMN "paymentMethod" TO "payment_method";
ALTER TABLE "Payment" RENAME COLUMN "transactionId" TO "transaction_id";
ALTER TABLE "Payment" RENAME COLUMN "gatewayResponse" TO "gateway_response";
ALTER TABLE "Payment" RENAME COLUMN "recordedAt" TO "recorded_at";
ALTER TABLE "Payment" RENAME COLUMN "recordedBy" TO "recorded_by";
ALTER TABLE "Payment" RENAME COLUMN "isRefunded" TO "is_refunded";
ALTER TABLE "Payment" RENAME COLUMN "refundedAt" TO "refunded_at";
ALTER TABLE "Payment" RENAME COLUMN "refundedBy" TO "refunded_by";
ALTER TABLE "Payment" RENAME COLUMN "createdAt" TO "created_at";
ALTER TABLE "Payment" RENAME COLUMN "updatedAt" TO "updated_at";
ALTER TABLE "Payment" RENAME COLUMN "subscriptionId" TO "subscription_id";
