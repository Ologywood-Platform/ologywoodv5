import { z } from 'zod';
import { protectedProcedure, router } from '../_core/trpc';
import {
  bookingWorkflowVersionCommandSchema, bookingWorkflowProposeSchema, bookingWorkflowApproveSchema, bookingWorkflowSignSchema,
} from '../../shared/bookingWorkflow';
import {
  getBookingWorkflowSnapshot, proposeBookingWorkflowPackage, approveBookingWorkflowPackage, signBookingWorkflowPackage,
  confirmBookingWorkflow, completeBookingWorkflow, getBookingWorkflowPackage,
} from '../services/bookingWorkflowService';
const bookingIdInput=z.object({bookingId:z.number().int().positive()}).strict();
export const bookingWorkflowRouter=router({
  getSnapshot:protectedProcedure.input(bookingIdInput).query(({ctx,input})=>getBookingWorkflowSnapshot(input.bookingId,ctx.user.id)),
  proposePackage:protectedProcedure.input(bookingWorkflowProposeSchema).mutation(({ctx,input})=>proposeBookingWorkflowPackage(ctx.user.id,input)),
  approvePackage:protectedProcedure.input(bookingWorkflowApproveSchema).mutation(({ctx,input})=>approveBookingWorkflowPackage(ctx.user.id,input,{ipAddress:ctx.req.ip,userAgent:ctx.req.headers['user-agent']})),
  signPackage:protectedProcedure.input(bookingWorkflowSignSchema).mutation(({ctx,input})=>signBookingWorkflowPackage(ctx.user.id,input,{ipAddress:ctx.req.ip,userAgent:ctx.req.headers['user-agent']})),
  confirm:protectedProcedure.input(bookingWorkflowVersionCommandSchema).mutation(({ctx,input})=>confirmBookingWorkflow(ctx.user.id,input)),
  complete:protectedProcedure.input(bookingWorkflowVersionCommandSchema).mutation(({ctx,input})=>completeBookingWorkflow(ctx.user.id,input)),
  getPackage:protectedProcedure.input(bookingIdInput.extend({versionId:z.number().int().positive().optional()}).strict()).query(({ctx,input})=>getBookingWorkflowPackage(input.bookingId,ctx.user.id,input.versionId)),
  createCheckout:protectedProcedure.input(bookingWorkflowVersionCommandSchema.extend({paymentType:z.enum(['deposit','final'])}).strict()).mutation(async({ctx,input})=>{
    const {createBookingWorkflowCheckout}=await import('../services/bookingWorkflowPaymentService');
    return createBookingWorkflowCheckout(ctx.user,input,ctx.req?.headers?.origin);
  }),
});
