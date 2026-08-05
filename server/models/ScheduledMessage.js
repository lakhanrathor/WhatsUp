const mongoose = require("mongoose");

const {
  ENCRYPTED_FIELDS,
  ATTACHMENT_FIELDS,
  bodyRequired
} = require("../lib/envelope");

const scheduledMessageSchema =
new mongoose.Schema({

chatId:{
type:mongoose.Schema.Types.ObjectId,
ref:"Chat",
required:true
},

senderId:{
type:mongoose.Schema.Types.ObjectId,
ref:"User",
required:true
},

/**
 * Plaintext body — only for unencrypted messages. An encrypted scheduled
 * message is sealed in the browser when it is queued, so the server holds
 * nothing readable while it waits.
 */
text:{
type:String,
required: bodyRequired
},

...ENCRYPTED_FIELDS,

/* A scheduled attachment is uploaded (and sealed) when it is queued, so the
   worker only has to copy these across when the message goes out. */
...ATTACHMENT_FIELDS,

visibilityType:{
type:String,
enum:[
"all",
"only",
"except"
],
default:"all"
},

visibleTo:[
{
type:mongoose.Schema.Types.ObjectId,
ref:"User"
}
],

scheduledFor:{
type:Date,
required:true
},

status:{
type:String,
enum:[
"scheduled",
"sent",
"cancelled"
],
default:"scheduled"
},

createdAt:{
type:Date,
default:Date.now
}

});

// The dispatcher polls for due messages every few seconds — keep it indexed.
scheduledMessageSchema.index({ status: 1, scheduledFor: 1 });
scheduledMessageSchema.index({ senderId: 1, status: 1 });

module.exports =
mongoose.model(
"ScheduledMessage",
scheduledMessageSchema
);
