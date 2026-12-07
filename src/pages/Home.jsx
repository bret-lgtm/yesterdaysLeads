import React from 'react';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { motion } from "framer-motion";
import { 
  ArrowRight, 
  Shield, 
  Zap, 
  Target,
  TrendingDown,
  Phone,
  FileCheck,
  Users,
  CheckCircle,
  Ban,
  HelpCircle
} from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";

const features = [
  {
    icon: Phone,
    title: "Phone Verified",
    description: "Never get a bad phone number. All of our leads are required to verify their phone via SMS before becoming a lead."
  },
  {
    icon: TrendingDown,
    title: "Aged Lead Pricing",
    description: "Get premium leads at a fraction of the cost. Our tiered pricing ensures you pay less for older leads."
  },
  {
    icon: Target,
    title: "Targeted Filters",
    description: "Filter by state, ZIP code, lead type, and age to find exactly what your business needs."
  },
  {
    icon: Shield,
    title: "Suppression Lists",
    description: "Never see the same lead twice. Your purchases are automatically added to your suppression list."
  },
  {
    icon: Zap,
    title: "Instant Delivery",
    description: "Download your leads immediately after purchase in CSV format, ready for your CRM."
  },
  {
    icon: FileCheck,
    title: "Quality Verified",
    description: "All leads are validated and deduplicated before being added to our inventory."
  }
];

const leadTypes = [
  { name: "Final Expense", value: "final_expense", color: "bg-cyan-100 text-cyan-700 hover:bg-cyan-200" },
  { name: "Premium Final Expense", value: "premium_final_expense", color: "bg-sky-100 text-sky-700 hover:bg-sky-200" },
  { name: "Life", value: "life", color: "bg-violet-100 text-violet-700 hover:bg-violet-200" },
  { name: "Veteran Life", value: "veteran_life", color: "bg-orange-100 text-orange-700 hover:bg-orange-200" },
  { name: "Retirement", value: "retirement", color: "bg-gray-100 text-red-600 hover:bg-gray-200" },
  { name: "Home", value: "home", color: "bg-emerald-100 text-emerald-700 hover:bg-emerald-200" },
  { name: "Auto", value: "auto", color: "bg-blue-100 text-blue-700 hover:bg-blue-200" },
  { name: "Medicare", value: "medicare", color: "bg-amber-100 text-amber-700 hover:bg-amber-200" },
  { name: "Health", value: "health", color: "bg-rose-100 text-rose-700 hover:bg-rose-200" },
  { name: "Annuity", value: "annuity", color: "bg-indigo-100 text-indigo-700 hover:bg-indigo-200" },
  { name: "Recruiting", value: "recruiting", color: "bg-teal-100 text-teal-700 hover:bg-teal-200" }
];

export default function Home() {
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white">
      {/* Hero Section */}
      <section className="relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-white to-white" />
        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 py-24 lg:py-32">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="text-center max-w-3xl mx-auto"
          >
            <Badge className="mb-6 bg-slate-100 text-slate-700 border-slate-200 px-4 py-1.5 text-sm pointer-events-none">
              Premium Aged Insurance Leads
            </Badge>
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-slate-900 tracking-tight mb-6">
              Phone Verified Leads at
              <span className="block text-transparent bg-clip-text bg-gradient-to-r from-emerald-600 to-emerald-400">
                Unbeatable Prices
              </span>
            </h1>
            <p className="text-xl text-slate-600 mb-8 leading-relaxed">
              Access our extensive database of aged insurance leads. 
              Filter by type, location, and age to find the perfect prospects for your business.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
              <Link to={createPageUrl('BrowseLeads')}>
                <Button size="lg" className="h-14 px-8 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-700 hover:from-emerald-700 hover:to-emerald-800 text-base shadow-lg shadow-emerald-500/30">
                  Browse Leads
                  <ArrowRight className="w-5 h-5 ml-2" />
                </Button>
              </Link>
              <Link to={createPageUrl('Pricing')}>
                <Button size="lg" variant="outline" className="h-14 px-8 rounded-xl border-slate-200 text-base">
                  View Pricing
                </Button>
              </Link>
            </div>
          </motion.div>

          {/* Lead Type Pills */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.3, duration: 0.6 }}
            className="flex flex-wrap justify-center gap-2 mt-12"
          >
            {leadTypes.map((type, i) => (
              <Link key={i} to={createPageUrl('BrowseLeads') + `?lead_type=${type.value}`}>
                <Badge className={`${type.color} border-0 px-4 py-2 text-sm font-medium cursor-pointer transition-colors`}>
                  {type.name}
                </Badge>
              </Link>
            ))}
          </motion.div>
        </div>
      </section>

      {/* The Aged Lead Antidote Section */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-24">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-4xl font-bold text-slate-900 mb-10 text-center">The Aged Lead Antidote</h2>
          
          <div className="text-center mb-12 space-y-4">
            <p className="text-lg">
              <span className="font-semibold text-red-600">The Problem:</span>{" "}
              <span className="text-slate-700">Most vendors sell "recycled garbage"—data sold 10+ times, harvested from junk surveys, and riddled with disconnected numbers.</span>
            </p>
            <p className="text-lg">
              <span className="font-semibold text-emerald-600">Our Solution:</span>{" "}
              <span className="text-slate-700">Yesterday's Leads provides high-intent, phone-verified data without the industry fluff.</span>
            </p>
          </div>

          <h3 className="text-3xl font-bold text-slate-900 mb-10 text-center">The Yesterday's Leads Difference</h3>

          <div className="grid md:grid-cols-2 gap-6 mb-10">
            <Card className="p-8 rounded-2xl border-slate-200/60 bg-white shadow-sm">
              <div className="h-14 w-14 rounded-xl bg-emerald-50 flex items-center justify-center mb-4">
                <Users className="w-7 h-7 text-emerald-600" />
              </div>
              <h4 className="font-semibold text-slate-900 text-xl mb-3">Capped Distribution</h4>
              <p className="text-slate-600">We stop the "Infinite Resale." Unlike competitors who sell leads into oblivion, we strictly limit distribution to protect your ROI.</p>
            </Card>
            
            <Card className="p-8 rounded-2xl border-slate-200/60 bg-white shadow-sm">
              <div className="h-14 w-14 rounded-xl bg-emerald-50 flex items-center justify-center mb-4">
                <Shield className="w-7 h-7 text-emerald-600" />
              </div>
              <h4 className="font-semibold text-slate-900 text-xl mb-3">Audit-Ready Compliance</h4>
              <p className="text-slate-600">No more TCPA nightmares. Every lead is 100% compliant, allowing you to dial with confidence.</p>
            </Card>
            
            <Card className="p-8 rounded-2xl border-slate-200/60 bg-white shadow-sm">
              <div className="h-14 w-14 rounded-xl bg-emerald-50 flex items-center justify-center mb-4">
                <CheckCircle className="w-7 h-7 text-emerald-600" />
              </div>
              <h4 className="font-semibold text-slate-900 text-xl mb-3">Phone-Verified Connectivity</h4>
              <p className="text-slate-600">We scrub and verify every number. Stop wasting hours on "disconnected" tones and start talking to live prospects.</p>
            </Card>
            
            <Card className="p-8 rounded-2xl border-slate-200/60 bg-white shadow-sm">
              <div className="h-14 w-14 rounded-xl bg-emerald-50 flex items-center justify-center mb-4">
                <Ban className="w-7 h-7 text-emerald-600" />
              </div>
              <h4 className="font-semibold text-slate-900 text-xl mb-3">Organic Intent Only</h4>
              <p className="text-slate-600">We banish "Garbage Data." No co-reg traps or "free gift card" click-bait—just real people who actually requested a quote.</p>
            </Card>
          </div>

          <div className="bg-emerald-50/50 border border-emerald-200/50 rounded-2xl p-6 text-center">
            <p className="text-xl font-semibold text-emerald-700">
              The Bottom Line: Quality, Phone-Verified Leads at Unbeatable Prices.
            </p>
          </div>
        </div>
      </section>

      {/* Features Section */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-24">
        <div className="text-center mb-16">
          <h2 className="text-3xl font-bold text-slate-900 mb-4">Why Choose Our Platform?</h2>
          <p className="text-slate-600 max-w-2xl mx-auto">
            Built specifically for insurance agents who need quality leads without breaking the bank
          </p>
        </div>

        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
          {features.map((feature, i) => (
            <motion.div
              key={i}
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.1, duration: 0.4 }}
              viewport={{ once: true }}
            >
              <Card className="p-6 rounded-2xl border-slate-200/60 h-full hover:shadow-lg transition-shadow">
                <div className="h-12 w-12 rounded-xl bg-emerald-50 flex items-center justify-center mb-4">
                  <feature.icon className="w-6 h-6 text-emerald-700" />
                </div>
                <h3 className="font-semibold text-slate-900 text-lg mb-2">{feature.title}</h3>
                <p className="text-slate-600">{feature.description}</p>
              </Card>
            </motion.div>
          ))}
        </div>
      </section>

      {/* CTA Section */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-24">
        <Card className="p-12 rounded-3xl bg-gradient-to-br from-emerald-700 to-emerald-800 text-center shadow-xl">
          <h2 className="text-3xl font-bold text-white mb-4">Ready to Grow Your Business?</h2>
          <p className="text-emerald-50 max-w-xl mx-auto mb-8">
            Start browsing our lead inventory today. No minimum purchases, no contracts.
          </p>
          <Link to={createPageUrl('BrowseLeads')}>
            <Button size="lg" className="h-14 px-8 rounded-xl bg-amber-500 text-white hover:bg-amber-600 text-base shadow-lg shadow-amber-500/30">
              Get Started Now
              <ArrowRight className="w-5 h-5 ml-2" />
            </Button>
          </Link>
        </Card>
      </section>

      {/* FAQ Section */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-24">
        <div className="text-center mb-12">
          <div className="flex items-center justify-center gap-3 mb-4">
            <div className="h-12 w-12 rounded-full bg-emerald-50 flex items-center justify-center">
              <HelpCircle className="w-6 h-6 text-emerald-600" />
            </div>
            <h2 className="text-4xl font-bold text-slate-900">Frequently Asked Questions</h2>
          </div>
          <p className="text-slate-600">
            Everything you need to know about our phone-verified aged leads
          </p>
        </div>

        <div className="max-w-3xl mx-auto">
          <Accordion type="single" collapsible className="space-y-4">
            <AccordionItem value="item-1" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                What exactly makes your leads "Phone-Verified"?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                Every prospect must verify their phone number via SMS before they become a lead in our system. This ensures you're getting valid, working contact information—not disconnected numbers or fake data.
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="item-2" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                How are leads priced?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                Our tiered pricing is based on lead age. Fresher leads (1-3 days old) command premium prices, while older leads (91+ days) are significantly discounted. This gives you flexibility to balance budget with freshness based on your business needs.
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="item-3" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                Why are "Unknown" leads half-price?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                Some leads may have incomplete location data (city or state marked as "Unknown"). While the phone number and other details are verified, the reduced price reflects the missing geographic information. These can still be valuable prospects at a bargain price.
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="item-4" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                Are these leads compliant with TCPA regulations?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                Yes. All leads are generated through compliant channels with proper consent. Every prospect has explicitly requested insurance information, giving you the legal foundation to make contact.
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="item-5" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                How many times is a lead sold?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                Only once per pricing tier, which means it could be sold up to a maximum of 5 times total over several months. Unlike other aged vendors who sell the same lead hundreds of even thousands of times, we limit how many times each lead is sold to preserve its value and your competitive advantage.
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="item-6" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                I'm tired of "Co-Reg" junk. Is this real intent?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                Absolutely. We don't use co-registration tricks or "free gift card" bait. These are genuine prospects who actively requested insurance quotes through legitimate channels.
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="item-7" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                How do I see my leads after I've purchased?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                After completing your purchase, you'll be redirected to a confirmation page where you can immediately download your leads in CSV format. You can also access all your past orders anytime from the "My Orders" page in your account.
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="item-8" className="bg-white rounded-2xl border border-slate-200/60 px-6 shadow-sm">
              <AccordionTrigger className="text-lg font-semibold text-slate-900 hover:no-underline py-5">
                Do you offer replacements or refunds on leads?
              </AccordionTrigger>
              <AccordionContent className="text-slate-600 pb-5">
                All leads are sold "as-is" and all sales are final. We do not offer replacements or refunds on purchased leads. Each lead is phone-verified at the time of entry and priced accordingly based on age. We recommend reviewing available lead details carefully before purchasing.
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>
      </section>
    </div>
  );
}