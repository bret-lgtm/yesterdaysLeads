import React, { useState, useEffect } from 'react';
import { base44 } from '@/api/base44Client';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { useCart } from '../components/useCart';
import { migrateLocalCartToDatabase } from '../components/cartMigration';
import { getReferralCode } from '../lib/referralTracking';
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Checkbox } from "@/components/ui/checkbox";

import { toast } from "sonner";
import { motion } from "framer-motion";
import { 
  ShoppingCart, 
  CreditCard, 
  ArrowLeft, 
  Loader2,
  CheckCircle,
  Download,
  Trash2
} from "lucide-react";

export default function Checkout() {
  const queryClient = useQueryClient();
  const [processing, setProcessing] = useState(false);
  const [orderComplete, setOrderComplete] = useState(false);
  const [completedOrder, setCompletedOrder] = useState(null);
  const [agreedToTerms, setAgreedToTerms] = useState(false);


  const { data: user, isLoading: userLoading } = useQuery({
    queryKey: ['currentUser'],
    queryFn: async () => {
      try {
        return await base44.auth.me();
      } catch {
        return null;
      }
    }
  });

  // Use cart hook
  const { cartItems, removeFromCart, clearLocalCart } = useCart(user);


  // Redirect to login if not authenticated
  useEffect(() => {
    if (!userLoading && !user) {
      base44.auth.redirectToLogin(window.location.pathname);
    }
  }, [user, userLoading]);

  // Migrate cart on sign-in
  useEffect(() => {
    if (user?.email) {
      migrateLocalCartToDatabase(user.email).then(() => {
        queryClient.invalidateQueries({ queryKey: ['cart'] });
      });
    }
  }, [user?.email, queryClient]);



  const subtotal = cartItems.reduce((sum, item) => sum + item.price, 0);

  // 3.5% payment processing fee, shown as its own line
  const PROCESSING_FEE_RATE = 0.035;
  const processingFee = Math.round(subtotal * PROCESSING_FEE_RATE * 100) / 100;
  const orderTotal = Math.round((subtotal + processingFee) * 100) / 100;

  // Group by lead type, then by age
  const groupedItems = React.useMemo(() => {
    const groups = {};
    cartItems.forEach(item => {
      const type = item.lead_type;
      if (!groups[type]) groups[type] = {};
      
      const ageKey = item.age_in_days;
      if (!groups[type][ageKey]) {
        groups[type][ageKey] = { count: 0, price: item.price, age_in_days: ageKey, items: [] };
      }
      groups[type][ageKey].count++;
      groups[type][ageKey].items.push(item);
    });
    return groups;
  }, [cartItems]);

  const handleCheckout = async () => {
    if (cartItems.length === 0) return;

    setProcessing(true);

    try {
      // Leads can be sold to another customer between adding them and paying, and a cart can
      // hold someone twice or someone this customer already has. Drop those from the cart
      // first so one stale lead never blocks the whole purchase.
      let itemsToBuy = cartItems;
      const availability = await base44.functions.invoke('checkLeadAvailability', {
        lead_ids: cartItems.map(item => item.lead_id)
      });
      const unavailableIds = new Set((availability.data?.unavailable || []).map(u => u.lead_id));
      if (unavailableIds.size > 0) {
        const removedCount = cartItems.filter(item => unavailableIds.has(item.lead_id)).length;
        const onlyRepeats = availability.data.unavailable.every(u => ['already_yours', 'same_person'].includes(u.reason));
        const why = onlyRepeats ? 'a repeat of someone you already have or have in this cart' : 'already sold or a repeat';
        itemsToBuy = cartItems.filter(item => !unavailableIds.has(item.lead_id));
        for (const item of cartItems.filter(i => unavailableIds.has(i.lead_id))) {
          removeFromCart(item.id);
        }
        toast.error(`${removedCount} lead${removedCount > 1 ? 's were' : ' was'} removed from your cart: ${why}.`);
        if (itemsToBuy.length === 0) {
          setProcessing(false);
          return;
        }
      }

      const response = await base44.functions.invoke('createCheckoutSession', {
        cartItems: itemsToBuy,
        customerEmail: user?.email,
        referralCode: getReferralCode()
      });

      if (response.data.freeOrder) {
        // Free order - skip Stripe and go straight to success
        setCompletedOrder({
          id: response.data.orderId,
          lead_count: itemsToBuy.length,
          total_price: 0,
          lead_data_snapshot: itemsToBuy
        });
        setOrderComplete(true);
        if (user?.email) {
          await base44.entities.CartItem.filter({ user_email: user.email }).then(items => {
            items.forEach(item => base44.entities.CartItem.delete(item.id));
          });
        }
      } else if (response.data.url) {
        window.location.href = response.data.url;
      } else {
        throw new Error('No checkout URL returned');
      }
    } catch (error) {
      // Show the server's actual reason (e.g. leads already sold) instead of a generic message
      const serverMessage = error?.response?.data?.error || error?.data?.error;
      toast.error(serverMessage || 'Failed to start checkout. Please try again.', {
        duration: serverMessage ? 8000 : 4000
      });
      console.error(error);
      setProcessing(false);
    }
  };

  const handleRemoveAll = async () => {
    if (user) {
      await base44.functions.invoke('clearCart', {});
      queryClient.invalidateQueries({ queryKey: ['cart'] });
      toast.success('Cart cleared');
    } else {
      clearLocalCart();
      toast.success('Cart cleared');
    }
  };

  const downloadCSV = async () => {
    if (!completedOrder?.lead_data_snapshot || completedOrder.lead_data_snapshot.length === 0) return;

    try {
      const response = await base44.functions.invoke('filterLeadsForCSV', {
        leads: completedOrder.lead_data_snapshot
      });

      if (!response.data.success) {
        toast.error('Failed to generate CSV');
        return;
      }

      const csvContent = response.data.csvContent;
      const blob = new Blob([csvContent], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `leads-order-${completedOrder.id}.csv`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      toast.error('Failed to download CSV');
      console.error(error);
    }
  };

  // Show loading while checking authentication
  if (userLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-600 mx-auto mb-4"></div>
          <p className="text-slate-600">Loading...</p>
        </div>
      </div>
    );
  }

  if (orderComplete) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white flex items-center justify-center p-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="max-w-md w-full"
        >
          <Card className="p-8 rounded-3xl border-slate-200/60 text-center">
            <div className="h-16 w-16 rounded-2xl bg-emerald-100 flex items-center justify-center mx-auto mb-6">
              <CheckCircle className="w-8 h-8 text-emerald-600" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900 mb-2">Order Complete!</h1>
            <p className="text-slate-500 mb-6">
              Your {completedOrder?.lead_count} leads are ready for download
            </p>

            <div className="bg-slate-50 rounded-2xl p-4 mb-6">
              <div className="flex justify-between text-sm mb-2">
                <span className="text-slate-500">Order ID</span>
                <span className="font-mono text-slate-700">{completedOrder?.id?.slice(0, 8)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-slate-500">Total Paid</span>
                <span className="font-semibold text-slate-900">${completedOrder?.total_price?.toFixed(2)}</span>
              </div>
            </div>

            <Button
              onClick={downloadCSV}
              className="w-full h-12 rounded-xl bg-slate-900 hover:bg-slate-800 mb-3"
            >
              <Download className="w-5 h-5 mr-2" />
              Download Leads CSV
            </Button>

            <Link to={createPageUrl('BrowseLeads')}>
              <Button variant="outline" className="w-full h-12 rounded-xl">
                Continue Browsing
              </Button>
            </Link>
          </Card>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
        {/* Header */}
        <div className="mb-8">
          <Link to={createPageUrl('BrowseLeads')} className="inline-flex items-center text-slate-500 hover:text-slate-700 mb-4">
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back to Browse
          </Link>
          <h1 className="text-3xl font-bold text-slate-900">Checkout</h1>
        </div>

        <div className="grid lg:grid-cols-3 gap-8">
          {/* Cart Items */}
          <div className="lg:col-span-2 space-y-4">
            <Card className="p-6 rounded-2xl border-slate-200/60">
              <div className="flex items-center gap-3 mb-6">
                <div className="h-10 w-10 rounded-xl bg-slate-100 flex items-center justify-center">
                  <ShoppingCart className="w-5 h-5 text-slate-600" />
                </div>
                <div>
                  <h2 className="font-semibold text-slate-900">Your Cart</h2>
                  <p className="text-sm text-slate-500">{cartItems.length} leads</p>
                </div>
              </div>

              {userLoading ? (
                <div className="animate-pulse space-y-4">
                  {[...Array(3)].map((_, i) => (
                    <div key={i} className="h-16 bg-slate-100 rounded-xl" />
                  ))}
                </div>
              ) : cartItems.length === 0 ? (
                <div className="text-center py-8">
                  <p className="text-slate-500">Your cart is empty</p>
                  <Link to={createPageUrl('BrowseLeads')}>
                    <Button variant="outline" className="mt-4 rounded-xl">
                      Browse Leads
                    </Button>
                  </Link>
                </div>
              ) : (
                <div className="space-y-4">
                  {Object.entries(groupedItems).map(([leadType, ageGroups]) => (
                    <div key={leadType} className="space-y-3">
                      <h3 className="text-sm font-semibold text-slate-700 uppercase tracking-wide">
                        {leadType.replace('_', ' ').split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}
                      </h3>
                      {Object.entries(ageGroups)
                        .sort(([a], [b]) => Number(a) - Number(b))
                        .map(([age, group]) => (
                          <div key={age} className="bg-slate-50 rounded-xl p-4">
                            <div className="flex items-center justify-between">
                              <div>
                                <p className="font-medium text-slate-900">
                                  {group.count} Leads
                                </p>
                                <p className="text-sm text-slate-500">
                                  {age} days old • ${group.price.toFixed(2)} each
                                </p>
                              </div>
                              <span className="font-semibold text-slate-900">
                                ${(group.count * group.price).toFixed(2)}
                              </span>
                            </div>
                          </div>
                        ))}
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    onClick={handleRemoveAll}
                    className="w-full rounded-xl border-slate-200 text-red-600 hover:text-red-700"
                  >
                    <Trash2 className="w-4 h-4 mr-2" />
                    Remove All
                  </Button>
                </div>
              )}
            </Card>
          </div>

          {/* Order Summary */}
          <div>
            <Card className="p-6 rounded-2xl border-slate-200/60 sticky top-8">
              <h2 className="font-semibold text-slate-900 mb-4">Order Summary</h2>

              <div className="space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-slate-500">Subtotal ({cartItems.length} leads)</span>
                  <span className="text-slate-900">${subtotal.toFixed(2)}</span>
                </div>

                <div className="flex justify-between text-sm">
                  <span className="text-slate-500">Processing Fee (3.5%)</span>
                  <span className="text-slate-900">${processingFee.toFixed(2)}</span>
                </div>

                <Separator />

                <div className="flex justify-between">
                  <span className="font-medium text-slate-900">Total</span>
                  <span className="text-2xl font-bold text-slate-900">${orderTotal.toFixed(2)}</span>
                </div>
              </div>

              <div className="flex items-start gap-3 mt-6 mb-4">
                <Checkbox
                  id="terms"
                  checked={agreedToTerms}
                  onCheckedChange={setAgreedToTerms}
                  className="mt-1"
                />
                <label htmlFor="terms" className="text-sm text-slate-600 cursor-pointer">
                  I agree to the{' '}
                  <Link to={createPageUrl('TermsOfService')} className="text-emerald-600 hover:underline" target="_blank">
                    Terms of Service
                  </Link>
                  {' '}and{' '}
                  <Link to={createPageUrl('PrivacyPolicy')} className="text-emerald-600 hover:underline" target="_blank">
                    Privacy Policy
                  </Link>
                </label>
              </div>

              <Button
                onClick={handleCheckout}
                disabled={cartItems.length === 0 || processing || !agreedToTerms}
                className="w-full h-12 rounded-xl bg-slate-900 hover:bg-slate-800"
              >
                {processing ? (
                  <>
                    <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <CreditCard className="w-5 h-5 mr-2" />
                    Complete Purchase
                  </>
                )}
              </Button>

              <p className="text-xs text-slate-400 text-center mt-4">
                Secure checkout. Your leads will be available immediately after purchase.
              </p>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}