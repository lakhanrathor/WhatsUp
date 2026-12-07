const mongoose =
require("mongoose");

const chatSchema = new mongoose.Schema({

  type:{
    type:String,
    enum:["private","group"],
    required:true
  },

  name:{
    type:String,
    required:true
  },

  members:[{
    type:mongoose.Schema.Types.ObjectId,
    ref:"User"
  }],

  activeMembers:[{
    type:mongoose.Schema.Types.ObjectId,
    ref:"User"
  }],

  removedMembers:[{
    user:{
      type:mongoose.Schema.Types.ObjectId,
      ref:"User"
    },
    removedAt:{
      type:Date,
      default:Date.now
    }
  }],

  /** The first admin (kept for older clients); always one of `admins` once that's set. */
  admin:{
    type:mongoose.Schema.Types.ObjectId,
    ref:"User"
  },

  /** Every admin of a group. Empty on groups made before multiple admins: then `admin` alone. */
  admins:[{
    type:mongoose.Schema.Types.ObjectId,
    ref:"User"
  }],

  /** Group photo (a Cloudinary URL); empty means the initials avatar. */
  photo:{
    type:String,
    default:""
  },

  /** Who may change or remove the group photo: any member (default) or only the admin. */
  photoPermission:{
    type:String,
    enum:["everyone","admins"],
    default:"everyone"
  },

  hiddenFor:[{
    type:mongoose.Schema.Types.ObjectId,
    ref:"User"
  }],

  messagingPermission:{

    mode:{
      type:String,
      enum:["everyone","admins","only","except"],
      default:"everyone"
    },

    allowedMembers:[{
      type:mongoose.Schema.Types.ObjectId,
      ref:"User"
    }],

    blockedMembers:[{
      type:mongoose.Schema.Types.ObjectId,
      ref:"User"
    }]

  },

  createdAt:{
    type:Date,
    default:Date.now
  },

  // Bumped on every new message so chat lists can sort by recent activity.
  updatedAt:{
    type:Date,
    default:Date.now
  },

  lastMessage:{
    type:mongoose.Schema.Types.ObjectId,
    ref:"Message",
    default:null
  },

  /** The newest reaction, for "Riya reacted 👍 to …" in the chat list. The emoji stays sealed on the message. */
  lastReaction:{
    message:{ type:mongoose.Schema.Types.ObjectId, ref:"Message" },
    user:{ type:mongoose.Schema.Types.ObjectId, ref:"User" },
    at:Date
  },

  unreadCounts:{
    type:Map,
    of:Number,
    default:{}
  }

});

// The chat-list query filters by membership and sorts by recent activity.
chatSchema.index({ activeMembers: 1, updatedAt: -1 });
chatSchema.index({ members: 1, updatedAt: -1 });

module.exports =
mongoose.model(
  "Chat",
  chatSchema
);
